#!/usr/bin/env bash
# Installs or updates estui as a system service. Run as root, on the server:
#
#   sudo ./install.sh path/to/estui [admin-user...]
#
# estui then runs as the "estui" system user from boot (port 8080, localhost
# only, until /etc/estui/config.yaml says otherwise). The admins named, and the
# user running sudo, join the estui group, which may without sudo:
#   - start, stop and restart it:  systemctl restart estui
#   - read its log:                journalctl -u estui
#   - edit /etc/estui/config.yaml
#   - deploy a new binary to /opt/estui/bin/estui
# Group membership applies from the admin's next login.
#
# Build the binary on a machine with Go, from the repository root:
#   GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -o estui-linux-amd64 .
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if [[ $EUID -ne 0 ]]; then
	echo "Run as root: sudo $0 $*" >&2
	exit 1
fi
if [[ $# -lt 1 || ! -f $1 ]]; then
	echo "Usage: sudo $0 path/to/estui [admin-user...]" >&2
	exit 1
fi
binary=$1
shift
admins=("$@")
if [[ -n ${SUDO_USER:-} && $SUDO_USER != root ]]; then
	admins+=("$SUDO_USER")
fi

echo "Creating the estui system user and group"
getent group estui >/dev/null || groupadd --system estui
id -u estui >/dev/null 2>&1 ||
	useradd --system --gid estui --home-dir /var/lib/estui --no-create-home \
		--shell /usr/sbin/nologin --comment "estui service" estui
for admin in "${admins[@]}"; do
	echo "Adding $admin to the estui and systemd-journal groups"
	usermod -aG estui,systemd-journal "$admin"
done

echo "Installing the binary into /opt/estui/bin"
install -d -o root -g estui -m 2775 /opt/estui /opt/estui/bin
# Install beside the target, then rename: a running estui keeps its binary.
install -o root -g estui -m 0755 "$binary" /opt/estui/bin/.estui.new
mv -f /opt/estui/bin/.estui.new /opt/estui/bin/estui

echo "Installing /etc/estui"
install -d -o root -g estui -m 2770 /etc/estui
if [[ ! -e /etc/estui/config.yaml ]]; then
	install -o root -g estui -m 0660 "$here/config.yaml" /etc/estui/config.yaml
fi

echo "Installing the service and its polkit rule"
install -m 0644 "$here/estui.service" /etc/systemd/system/estui.service
[[ -d /etc/polkit-1/rules.d ]] || install -d -m 0755 /etc/polkit-1/rules.d
install -m 0644 "$here/50-estui.rules" /etc/polkit-1/rules.d/50-estui.rules

# A user service of the same name, from deploy/systemd/install.sh, would
# compete for the port.
for admin in "${admins[@]}"; do
	if systemctl --user -M "$admin@" is-enabled --quiet estui.service 2>/dev/null; then
		echo "Disabling $admin's estui user service"
		systemctl --user -M "$admin@" disable --now estui.service || true
	fi
done

systemctl daemon-reload
systemctl enable estui.service
echo "Starting estui (a running migration stops at a resumable checkpoint first)"
systemctl restart estui.service
systemctl --no-pager --lines=5 status estui.service || true
