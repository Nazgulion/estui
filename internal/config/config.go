package config

import (
	"fmt"
	"os"
	"path/filepath"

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
}

func DefaultConfig() *Config {
	return &Config{
		LogLevel: "info",
		LogFile:  "estui.log",
		Port:     8080,
	}
}

// Load reads the config file. A missing file is an error: a generated default
// would have no clusters and could not start.
func Load(path string) (*Config, error) {
	cfg := DefaultConfig()

	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, fmt.Errorf("config file %s not found; create it with at least one source and one target (see README)", path)
		}
		return nil, fmt.Errorf("read config: %w", err)
	}

	if err := yaml.Unmarshal(data, cfg); err != nil {
		return nil, fmt.Errorf("parse config: %w", err)
	}

	if cfg.LogLevel == "" {
		cfg.LogLevel = "info"
	}
	if cfg.LogFile == "" {
		cfg.LogFile = "estui.log"
	}
	// Like the migration state, a relative log path is beside the config,
	// whatever directory estui is started from (a service has no useful one).
	if !filepath.IsAbs(cfg.LogFile) {
		dir, err := filepath.Abs(filepath.Dir(path))
		if err != nil {
			return nil, fmt.Errorf("resolve config directory: %w", err)
		}
		cfg.LogFile = filepath.Join(dir, cfg.LogFile)
	}
	if cfg.Port == 0 {
		cfg.Port = 8080
	}

	return cfg, nil
}
