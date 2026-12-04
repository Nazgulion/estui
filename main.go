package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"estui/internal/config"
	"estui/internal/elastic"
	"estui/internal/logging"
	"estui/internal/web"
)

func main() {
	port := flag.Int("port", 0, "web server port (overrides port in config.yaml)")
	stateDir := flag.String("state-dir", "", "directory for migration_state.json and a relative log_file (default: the config file's directory)")
	flag.Parse()
	cfgPath := "config.yaml"
	if flag.NArg() > 0 {
		cfgPath = flag.Arg(0)
	}
	// SIGINT or SIGTERM (systemctl stop) starts a clean shutdown; a second
	// signal ends the process at once.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	context.AfterFunc(ctx, stop)
	if err := run(ctx, cfgPath, *stateDir, *port); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// run serves the web UI until ctx is cancelled or the server fails. Returning
// instead of exiting lets deferred cleanup, such as flushing the log, run.
func run(ctx context.Context, cfgPath, stateDir string, portOverride int) error {
	cfg, err := config.LoadIn(cfgPath, stateDir)
	if err != nil {
		return fmt.Errorf("failed to load config: %w", err)
	}
	port := cfg.Port
	if portOverride != 0 {
		port = portOverride
	}

	log := logging.New(cfg.LogFile, logging.ParseLevel(cfg.LogLevel))
	defer log.Close()
	log.Info("app", "starting estui web on port %d (log: %s, level: %s)", port, cfg.LogFile, cfg.LogLevel)
	fail := func(err error) error {
		log.Error("app", "%v", err)
		return err
	}

	if _, err := os.Stat(cfgPath); errors.Is(err, os.ErrNotExist) {
		log.Info("app", "no config file at %s; using defaults", cfgPath)
	}
	if stateDir == "" {
		// Migration state is kept beside the config, even one not written yet.
		stateDir = filepath.Dir(cfgPath)
	}
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return fail(fmt.Errorf("create state directory: %w", err))
	}
	// No cluster is needed to start: each side is connected from the UI when it
	// is first used. A configured one is connected now if it is reachable;
	// otherwise its address is offered in the UI.
	connect := func(side string, conns []config.ESConnection) (*elastic.Client, config.ESConnection) {
		if len(conns) == 0 {
			log.Info("app", "no %s cluster configured; connect one from the UI", side)
			return nil, config.ESConnection{}
		}
		client, err := elastic.NewClient(conns[0], log)
		if err != nil {
			log.Warn("app", "%s %s not connected: %v", side, conns[0].Name, err)
			return nil, conns[0]
		}
		log.Info("app", "connected to %s: %s", side, conns[0].Name)
		return client, conns[0]
	}
	srcClient, srcCfg := connect("source", cfg.Sources)
	tgtClient, tgtCfg := connect("target", cfg.Targets)

	server := web.New(srcClient, tgtClient, srcCfg, tgtCfg, cfgPath, log, port)
	server.AddConnections(append(append([]config.ESConnection{}, cfg.Sources...), cfg.Targets...)...)
	server.Listen, server.AllowedHosts, server.Password = cfg.Listen, cfg.AllowedHosts, cfg.UIPassword
	server.TLSCert, server.TLSKey = cfg.TLSCert, cfg.TLSKey
	if server.StatePath, err = filepath.Abs(filepath.Join(stateDir, "migration_state.json")); err != nil {
		return fail(fmt.Errorf("resolve state directory: %w", err))
	}
	log.Info("app", "migration state: %s", server.StatePath)
	if err := server.Run(ctx); err != nil {
		return fail(fmt.Errorf("server error: %w", err))
	}
	return nil
}
