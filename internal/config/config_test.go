package config

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestLoadWithoutAFileUsesDefaults(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.yaml")
	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("missing config: %v", err)
	}
	// No clusters: they are connected from the UI.
	if len(cfg.Sources) != 0 || len(cfg.Targets) != 0 || cfg.Port != 8080 || cfg.LogFile != filepath.Join(dir, "estui.log") {
		t.Fatalf("defaults: %+v", cfg)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("Load must not create a config file")
	}
}

func TestLoadIgnoresRetiredKeys(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")
	raw := "sources:\n  - name: a\n    hosts: [http://a:9200]\n    remote_reindex_host: http://old:9200\ntargets:\n  - name: b\n    hosts: [http://b:9200]\n"
	if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.Sources) != 1 || cfg.Sources[0].Hosts[0] != "http://a:9200" || cfg.Port != 8080 || cfg.LogLevel != "info" {
		t.Fatalf("%+v", cfg)
	}
}

func TestLoadPlacesRelativeLogFileBesideConfig(t *testing.T) {
	dir := t.TempDir()
	for raw, want := range map[string]string{
		"":                                     filepath.Join(dir, "estui.log"),
		"log_file: logs/estui.log\n":           filepath.Join(dir, "logs", "estui.log"),
		"log_file: /var/log/estui/estui.log\n": "/var/log/estui/estui.log",
	} {
		path := filepath.Join(dir, "config.yaml")
		if err := os.WriteFile(path, []byte(raw+"sources: [{name: a, hosts: [http://a:9200]}]\ntargets: [{name: b, hosts: [http://b:9200]}]\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		// The working directory must not matter.
		t.Chdir(t.TempDir())
		cfg, err := Load(path)
		if err != nil {
			t.Fatal(err)
		}
		if cfg.LogFile != want {
			t.Fatalf("log_file %q: got %s, want %s", raw, cfg.LogFile, want)
		}
	}
}

func TestLoadNetworkAccess(t *testing.T) {
	const password = "correct-horse-battery"
	for _, tc := range []struct {
		name, raw, err string
		listen         string
		hosts          []string
	}{
		{name: "default is loopback", raw: "", listen: "127.0.0.1"},
		{name: "localhost", raw: "listen: localhost\n", listen: "localhost"},
		{name: "network without password", raw: "listen: 0.0.0.0\nallowed_hosts: [a.example]\n", err: "set ui_password"},
		{name: "short password", raw: "listen: 0.0.0.0\nallowed_hosts: [a.example]\nui_password: short\n", err: "at least 12"},
		{name: "all interfaces need hosts", raw: "listen: 0.0.0.0\nui_password: " + password + "\n", err: "set allowed_hosts"},
		{name: "all interfaces", raw: "listen: 0.0.0.0\nallowed_hosts: [A.Example, 10.0.0.5]\nui_password: " + password + "\n", listen: "0.0.0.0", hosts: []string{"a.example", "10.0.0.5"}},
		{name: "specific IP is allowed", raw: "listen: 10.0.0.5\nui_password: " + password + "\n", listen: "10.0.0.5", hosts: []string{"10.0.0.5"}},
		{name: "IPv6", raw: "listen: \"[::]\"\nallowed_hosts: [\"[fd00::5]\"]\nui_password: " + password + "\n", listen: "::", hosts: []string{"fd00::5"}},
		{name: "port in listen", raw: "listen: 0.0.0.0:8080\n", err: "set the port with port"},
		{name: "port in allowed host", raw: "listen: 0.0.0.0\nallowed_hosts: [a.example:8080]\nui_password: " + password + "\n", err: "without a scheme or port"},
		{name: "scheme in allowed host", raw: "listen: 0.0.0.0\nallowed_hosts: [\"https://a.example\"]\nui_password: " + password + "\n", err: "without a scheme or port"},
		{name: "half of TLS", raw: "tls_cert: cert.pem\n", err: "both tls_cert and tls_key"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "config.yaml")
			if err := os.WriteFile(path, []byte(tc.raw), 0o600); err != nil {
				t.Fatal(err)
			}
			cfg, err := Load(path)
			if tc.err != "" {
				if err == nil || !strings.Contains(err.Error(), tc.err) {
					t.Fatalf("got %v, want an error containing %q", err, tc.err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if cfg.Listen != tc.listen || !slices.Equal(cfg.AllowedHosts, tc.hosts) {
				t.Fatalf("listen %q hosts %q", cfg.Listen, cfg.AllowedHosts)
			}
		})
	}
}

func TestLoadPlacesRelativeTLSFilesBesideConfig(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.yaml")
	if err := os.WriteFile(path, []byte("tls_cert: cert.pem\ntls_key: /etc/key.pem\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.TLSCert != filepath.Join(dir, "cert.pem") || cfg.TLSKey != "/etc/key.pem" {
		t.Fatalf("cert %s key %s", cfg.TLSCert, cfg.TLSKey)
	}
}

func TestLoadInPlacesTheLogInTheStateDirectory(t *testing.T) {
	state := t.TempDir()
	cfg, err := LoadIn(filepath.Join(t.TempDir(), "config.yaml"), state)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.LogFile != filepath.Join(state, "estui.log") {
		t.Fatalf("log file %s", cfg.LogFile)
	}
}

// The service's starter config must load as installed, with any of its
// settings uncommented, and even with one # stripped from every line: the
// explanations are ## so they stay comments.
func TestSystemServiceTemplate(t *testing.T) {
	raw, err := os.ReadFile("../../deploy/systemd/system/config.yaml")
	if err != nil {
		t.Fatal(err)
	}
	load := func(text string) *Config {
		t.Helper()
		path := filepath.Join(t.TempDir(), "config.yaml")
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		cfg, err := Load(path)
		if err != nil {
			t.Fatalf("%v\n%s", err, text)
		}
		return cfg
	}
	if cfg := load(string(raw)); cfg.Remote() || len(cfg.Sources) != 0 || cfg.TLSCert != "" {
		t.Fatalf("installed template is not the defaults: %+v", cfg)
	}
	lines := strings.Split(string(raw), "\n")
	for i, line := range lines {
		lines[i] = strings.TrimPrefix(strings.TrimPrefix(line, "#"), " ")
	}
	cfg := load(strings.Join(lines, "\n"))
	if !cfg.Remote() || len(cfg.Sources) != 1 || len(cfg.Targets) != 1 || cfg.TLSKey == "" {
		t.Fatalf("uncommented template: %+v", cfg)
	}
}
