package web

import (
	"context"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// notifications listens on a fake systemd notify socket.
func notifications(t *testing.T) <-chan string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "notify.sock")
	listener, err := net.ListenUnixgram("unixgram", &net.UnixAddr{Name: path, Net: "unixgram"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	t.Setenv("NOTIFY_SOCKET", path)
	messages := make(chan string, 16)
	go func() {
		buf := make([]byte, 512)
		for {
			n, err := listener.Read(buf)
			if err != nil {
				return
			}
			messages <- string(buf[:n])
		}
	}()
	return messages
}

func receive(t *testing.T, messages <-chan string, prefix string) string {
	t.Helper()
	select {
	case message := <-messages:
		if !strings.HasPrefix(message, prefix) {
			t.Fatalf("got notification %q, want %s…", message, prefix)
		}
		return message
	case <-time.After(5 * time.Second):
		t.Fatalf("no %s notification", prefix)
		return ""
	}
}

func TestRunStopsAtACheckpointOnShutdown(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	messages := notifications(t)
	s, _, _ := testServer(t)
	s.Port = 0

	// A migration that checkpoints only when released after being stopped.
	stopped, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	s.migrateMu.Lock()
	s.migrateActive = true
	s.migrateCancel = func() { close(stopped) }
	s.migrateDone = done
	s.migrateMu.Unlock()
	go func() {
		<-stopped
		<-release
		close(done)
	}()

	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan error, 1)
	go func() { result <- s.Run(ctx) }()

	ready := receive(t, messages, "READY=1")
	address := ready[strings.Index(ready, "http://"):]
	if resp, err := http.Get(address + "/api/migrate/status"); err != nil {
		t.Fatal(err)
	} else {
		_ = resp.Body.Close()
	}

	cancel()
	receive(t, messages, "STOPPING=1")
	select {
	case <-stopped:
	case <-time.After(5 * time.Second):
		t.Fatal("shutdown did not stop the running migration")
	}
	select {
	case err := <-result:
		t.Fatalf("Run returned before the migration checkpointed: %v", err)
	case <-time.After(200 * time.Millisecond):
	}
	if _, err := http.Get(address + "/api/migrate/status"); err == nil {
		t.Fatal("still accepting requests while shutting down")
	}

	close(release)
	select {
	case err := <-result:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not return after the migration ended")
	}
	// The process lock is released, so the service can start again at once.
	again, err := acquireProcessLock(s.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	again()
}

func TestRunReportsAPortInUse(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	s, _, _ := testServer(t)
	s.Port = busy.Addr().(*net.TCPAddr).Port
	if err := s.Run(context.Background()); err == nil || !strings.Contains(err.Error(), "address already in use") {
		t.Fatalf("Run on a busy port: %v", err)
	}
}
