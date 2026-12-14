package elastic

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"time"

	"github.com/elastic/go-elasticsearch/v8"

	"estui/internal/config"
	"estui/internal/logging"
)

// ErrNotConnected is returned by every method of a nil *Client: a side of the
// dashboard nobody has connected yet. estui starts with no clusters; the UI
// connects each one when it is needed.
var ErrNotConnected = errors.New("not connected: enter the cluster's address and connect")

type Client struct {
	es  *elasticsearch.Client
	cfg config.ESConnection
}

// Use native JSON on 7.x and the v8 REST contract on 8.x/9.x. Selecting at
// the wire boundary also overrides ELASTIC_CLIENT_APIVERSIONING, which would
// otherwise make the v8 SDK send unsupported compatible-with=8 headers to 7.x.
// apiVersion is set during connection setup, before this client is published.
type versionTransport struct {
	base       http.RoundTripper
	apiVersion int
}

func (t *versionTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	req = req.Clone(req.Context())
	mediaType := "application/json"
	if t.apiVersion == 8 {
		mediaType = "application/vnd.elasticsearch+json;compatible-with=8"
	}
	req.Header.Set("Accept", mediaType)
	if req.Body != nil && req.Body != http.NoBody {
		req.Header.Set("Content-Type", mediaType)
	} else {
		req.Header.Del("Content-Type")
	}
	return t.base.RoundTrip(req)
}

func NewClient(conn config.ESConnection, log *logging.Logger) (*Client, error) {
	return NewClientContext(context.Background(), conn, log)
}

// NewClientContext connects like NewClient; ctx bounds the version check, so
// a caller can abandon a cluster that does not answer.
func NewClientContext(ctx context.Context, conn config.ESConnection, log *logging.Logger) (*Client, error) {
	if len(conn.Hosts) != 1 {
		return nil, fmt.Errorf("exactly one cluster endpoint is required; use a load balancer for multiple nodes")
	}
	endpoint, err := url.Parse(conn.Hosts[0])
	if err != nil || endpoint.Hostname() == "" || (endpoint.Scheme != "https" && endpoint.Scheme != "http") || endpoint.User != nil || endpoint.RawQuery != "" || endpoint.Fragment != "" {
		return nil, fmt.Errorf("endpoint must be an HTTP(S) URL without embedded credentials, query, or fragment")
	}
	if conn.Insecure {
		return nil, fmt.Errorf("insecure_skip_verify is not permitted; configure a trusted CA instead")
	}
	base, err := newTransport(conn.CACert)
	if err != nil {
		return nil, err
	}
	log.Debug("elastic", "creating client for %s on %v", conn.Name, conn.Hosts)
	transport := &versionTransport{base: base}
	es, err := elasticsearch.NewClient(elasticsearch.Config{
		Addresses:    conn.Hosts,
		DisableRetry: true,
		Username:     conn.Username,
		Password:     conn.Password,
		APIKey:       conn.APIKey,
		Transport:    transport,
	})
	if err != nil {
		return nil, fmt.Errorf("create ES client: %w", err)
	}
	major, err := serverMajor(ctx, es)
	if err != nil {
		return nil, err
	}
	if major == 8 || major == 9 {
		transport.apiVersion = 8
	}
	log.Info("elastic", "connected to %s at %v", conn.Name, conn.Hosts)
	return &Client{es: es, cfg: conn}, nil
}

// newTransport returns an HTTP transport with bounded timeouts that trusts
// caCertPath when one is given; otherwise the system roots.
func newTransport(caCertPath string) (*http.Transport, error) {
	base := &http.Transport{
		MaxIdleConnsPerHost:   10,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second}).DialContext,
	}
	if caCertPath == "" {
		return base, nil
	}
	caCert, err := os.ReadFile(caCertPath)
	if err != nil {
		return nil, fmt.Errorf("read CA cert: %w", err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caCert) {
		return nil, fmt.Errorf("CA certificate contains no valid certificates")
	}
	base.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	return base, nil
}

// serverMajor connects once and returns the cluster's major version, which
// selects the API compatibility headers.
func serverMajor(ctx context.Context, es *elasticsearch.Client) (int, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	info, err := es.Info(es.Info.WithContext(ctx))
	if err != nil {
		return 0, fmt.Errorf("connect to ES: %w", err)
	}
	defer info.Body.Close()
	if info.IsError() {
		return 0, fmt.Errorf("connect to ES: HTTP %d", info.StatusCode)
	}
	var identity struct {
		Version struct {
			Number string `json:"number"`
		} `json:"version"`
	}
	if err := json.NewDecoder(info.Body).Decode(&identity); err != nil {
		return 0, fmt.Errorf("read Elasticsearch version: %w", err)
	}
	major, _, err := parseReleaseVersion(identity.Version.Number)
	return major, err
}

// ES returns the underlying client, or nil when c is not connected.
func (c *Client) ES() *elasticsearch.Client {
	if c == nil {
		return nil
	}
	return c.es
}

func (c *Client) Name() string {
	if c == nil {
		return ""
	}
	return c.cfg.Name
}
