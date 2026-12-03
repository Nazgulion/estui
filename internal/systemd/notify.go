// Package systemd reports service state to systemd (sd_notify), so a
// Type=notify unit knows when estui is serving and when it is stopping.
package systemd

import (
	"net"
	"os"
)

// Notify sends state, such as "READY=1" or "STOPPING=1", to the service
// manager. Outside systemd, where NOTIFY_SOCKET is unset, it does nothing.
func Notify(state string) error {
	socket := os.Getenv("NOTIFY_SOCKET")
	if socket == "" {
		return nil
	}
	// A leading @ names a socket in the abstract namespace.
	if socket[0] == '@' {
		socket = "\x00" + socket[1:]
	}
	conn, err := net.DialUnix("unixgram", nil, &net.UnixAddr{Name: socket, Net: "unixgram"})
	if err != nil {
		return err
	}
	defer conn.Close()
	_, err = conn.Write([]byte(state))
	return err
}
