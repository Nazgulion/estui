package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"estui/internal/config"
	"estui/internal/elastic"
	"estui/internal/logging"
	"estui/internal/web"
)

func main() {
	port := flag.Int("port", 0, "web server port (overrides port in config.yaml)")
	flag.Parse()
	cfgPath := "config.yaml"
	if flag.NArg() > 0 {
		cfgPath = flag.Arg(0)
	}
	// SIGINT or SIGTERM (systemctl stop) starts a clean shutdown; a second
	// signal ends the process at once.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	context.AfterFunc(ctx, stop)
	if err := run(ctx, cfgPath, *port); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// run serves the web UI until ctx is cancelled or the server fails. Returning
// instead of exiting lets deferred cleanup, such as flushing the log, run.
func run(ctx context.Context, cfgPath string, portOverride int) error {
	cfg, err := config.Load(cfgPath)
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

	if len(cfg.Sources) == 0 {
		return fail(errors.New("no source Elasticsearch configured"))
	}
	if len(cfg.Targets) == 0 {
		return fail(errors.New("no target Elasticsearch configured"))
	}
	srcClient, err := elastic.NewClient(cfg.Sources[0], log)
	if err != nil {
		return fail(fmt.Errorf("source connection failed: %w", err))
	}
	log.Info("app", "connected to source: %s", cfg.Sources[0].Name)
	tgtClient, err := elastic.NewClient(cfg.Targets[0], log)
	if err != nil {
		return fail(fmt.Errorf("target connection failed: %w", err))
	}
	log.Info("app", "connected to target: %s", cfg.Targets[0].Name)

	server := web.New(srcClient, tgtClient, cfg.Sources[0], cfg.Targets[0], cfgPath, log, port)
	server.AddConnections(append(append([]config.ESConnection{}, cfg.Sources...), cfg.Targets...)...)
	fmt.Printf("estui web server → http://localhost:%d\n", port)
	if err := server.Run(ctx); err != nil {
		return fail(fmt.Errorf("server error: %w", err))
	}
	return nil
}
