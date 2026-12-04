package config

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"

	"gopkg.in/yaml.v3"
)

// ESConnection describes one cluster. Unknown keys, such as the retired
// remote_reindex_host, are ignored so older config files still load.
type ESConnection struct {
	Name     string   `yaml:"name"`
	Hosts    []string `yaml:"hosts"`
	Username string   `yaml:"username"`
	Password string   `yaml:"password"`
	APIKey   string   `yaml:"api_key"`
	CACert   string   `yaml:"ca_cert"`
	Insecure bool     `yaml:"insecure_skip_verify"`
}

type Config struct {
	LogLevel string         `yaml:"log_level"`
	LogFile  string         `yaml:"log_file"`
	Port     int            `yaml:"port"`
	Sources  []ESConnection `yaml:"sources"`
	Targets  []ESConnection `yaml:"targets"`

	// Listen is the address to serve on, without the port: 127.0.0.1 by
	// default. Any other address makes the dashboard reachable from the
	// network, so UIPassword is then required.
	Listen string `yaml:"listen"`
	// AllowedHosts are the names or IPs, without a port, that browsers use to
	// reach estui besides localhost. Requests naming any other host are
	// refused, which defeats DNS rebinding. A specific Listen IP is added.
	AllowedHosts []string `yaml:"allowed_hosts"`
	// UIPassword, when set, is asked for by the browser (HTTP Basic, any user
	// name) before anything is served.
	UIPassword string `yaml:"ui_password"`
	// TLSCert and TLSKey, both PEM files, serve HTTPS instead of HTTP.
	TLSCert string `yaml:"tls_cert"`
	TLSKey  string `yaml:"tls_key"`
}

// MinUIPasswordLength is the shortest ui_password accepted for a dashboard
// reachable from the network.
const MinUIPasswordLength = 12

// IsLoopback reports whether a listen address is reachable only from this
// machine.
func IsLoopback(address string) bool {
	if strings.EqualFold(address, "localhost") {
		return true
	}
	ip := net.ParseIP(address)
	return ip != nil && ip.IsLoopback()
}

// Remote reports whether the dashboard is reachable from other machines.
func (c *Config) Remote() bool { return !IsLoopback(c.Listen) }

// checkAccess validates and normalizes the network settings.
func (c *Config) checkAccess() error {
	c.Listen = strings.Trim(strings.TrimSpace(c.Listen), "[]")
	if c.Listen == "" {
		c.Listen = "127.0.0.1"
	}
	if _, _, err := net.SplitHostPort(c.Listen); err == nil || strings.Contains(c.Listen, "/") {
		return fmt.Errorf("listen takes only an address, such as 0.0.0.0 or 10.0.0.5; set the port with port")
	}
	hosts := make([]string, 0, len(c.AllowedHosts)+1)
	for _, host := range c.AllowedHosts {
		host = strings.ToLower(strings.Trim(strings.TrimSpace(host), "[]"))
		if _, _, err := net.SplitHostPort(host); err == nil || host == "" || strings.ContainsAny(host, "/ ") {
			return fmt.Errorf("allowed_hosts entry %q: give a name or IP, without a scheme or port", host)
		}
		hosts = append(hosts, host)
	}
	if ip := net.ParseIP(c.Listen); (ip == nil || !ip.IsUnspecified()) && !IsLoopback(c.Listen) {
		hosts = append(hosts, strings.ToLower(c.Listen))
	}
	c.AllowedHosts = hosts
	if (c.TLSCert == "") != (c.TLSKey == "") {
		return fmt.Errorf("set both tls_cert and tls_key, or neither")
	}
	if !c.Remote() {
		return nil
	}
	if len(c.UIPassword) < MinUIPasswordLength {
		return fmt.Errorf("listen %s makes estui reachable from the network, where anyone could delete indices: set ui_password (at least %d characters)",
			c.Listen, MinUIPasswordLength)
	}
	if len(c.AllowedHosts) == 0 {
		return fmt.Errorf("listen %s: set allowed_hosts to the names or IPs people will use in the browser", c.Listen)
	}
	return nil
}

func DefaultConfig() *Config {
	return &Config{
		LogLevel: "info",
		LogFile:  "estui.log",
		Port:     8080,
	}
}

// Load reads the config file. The file is optional: without it estui runs
// with the defaults and no clusters, which are connected from the UI. Clusters
// listed in it are optional too; they supply addresses and credentials.
// A relative log_file is placed beside the config, like the migration state.
func Load(path string) (*Config, error) { return LoadIn(path, "") }

// LoadIn is Load with the data directory, which holds the migration state and
// a relative log_file, set to stateDir; empty means the config's directory.
func LoadIn(path, stateDir string) (*Config, error) {
	cfg := DefaultConfig()

	data, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return nil, fmt.Errorf("read config: %w", err)
	}
	if err == nil {
		if err := yaml.Unmarshal(data, cfg); err != nil {
			return nil, fmt.Errorf("parse config: %w", err)
		}
	}

	if cfg.LogLevel == "" {
		cfg.LogLevel = "info"
	}
	if cfg.LogFile == "" {
		cfg.LogFile = "estui.log"
	}
	// Like the migration state, a relative log path is in the data directory,
	// whatever directory estui is started from (a service has no useful one).
	if !filepath.IsAbs(cfg.LogFile) {
		if stateDir == "" {
			stateDir = filepath.Dir(path)
		}
		dir, err := filepath.Abs(stateDir)
		if err != nil {
			return nil, fmt.Errorf("resolve state directory: %w", err)
		}
		cfg.LogFile = filepath.Join(dir, cfg.LogFile)
	}
	if cfg.Port == 0 {
		cfg.Port = 8080
	}
	if err := cfg.checkAccess(); err != nil {
		return nil, err
	}
	// Relative TLS files, like the log, are beside the config.
	for _, file := range []*string{&cfg.TLSCert, &cfg.TLSKey} {
		if *file != "" && !filepath.IsAbs(*file) {
			dir, err := filepath.Abs(filepath.Dir(path))
			if err != nil {
				return nil, fmt.Errorf("resolve config directory: %w", err)
			}
			*file = filepath.Join(dir, *file)
		}
	}

	return cfg, nil
}
