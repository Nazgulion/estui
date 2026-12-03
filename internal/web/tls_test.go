package web

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// selfSigned writes a certificate for 127.0.0.1 and its key.
func selfSigned(t *testing.T) (certFile, keyFile string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "estui test"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	certFile, keyFile = filepath.Join(dir, "cert.pem"), filepath.Join(dir, "key.pem")
	if err := os.WriteFile(certFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0o600); err != nil {
		t.Fatal(err)
	}
	return certFile, keyFile
}

func TestRunServesHTTPSWithAPassword(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	messages := notifications(t)
	s, _, _ := testServer(t)
	s.Port = 0
	s.Listen = "127.0.0.1"
	s.AllowedHosts = []string{"127.0.0.1"}
	s.Password = "correct-horse-battery"
	s.TLSCert, s.TLSKey = selfSigned(t)

	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan error, 1)
	go func() { result <- s.Run(ctx) }()
	ready := receive(t, messages, "READY=1")
	if !strings.Contains(ready, "https://127.0.0.1:") {
		t.Fatalf("not serving HTTPS: %q", ready)
	}
	address := ready[strings.Index(ready, "https://"):]
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}} //nolint:gosec // self-signed test certificate
	status := func(password string) int {
		r, _ := http.NewRequest("GET", address+"/api/migrate/status", nil)
		if password != "" {
			r.SetBasicAuth("admin", password)
		}
		resp, err := client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		return resp.StatusCode
	}
	if got := status(""); got != 401 {
		t.Fatalf("without the password: %d", got)
	}
	if got := status("correct-horse-battery"); got != 200 {
		t.Fatalf("with the password: %d", got)
	}
	cancel()
	if err := <-result; err != nil {
		t.Fatal(err)
	}
}

func TestRunRejectsAMissingCertificate(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	s, _, _ := testServer(t)
	s.Port = 0
	s.TLSCert, s.TLSKey = filepath.Join(t.TempDir(), "none.pem"), filepath.Join(t.TempDir(), "none.key")
	if err := s.Run(context.Background()); err == nil || !strings.Contains(err.Error(), "tls_cert") {
		t.Fatalf("missing certificate: %v", err)
	}
}
