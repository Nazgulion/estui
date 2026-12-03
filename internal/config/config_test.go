package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadMissingFileIsAnError(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")
	if _, err := Load(path); err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("missing config: %v", err)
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
