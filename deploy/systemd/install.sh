#!/usr/bin/env bash
# Installs or updates estui as a systemd user service.
#
#   deploy/systemd/install.sh [path/to/config.yaml]
#
# Builds estui into ~/.local/bin, installs the unit for the current user,
# points it at the config (default ~/.config/estui/config.yaml), then enables
# and (re)starts it. The config is optional: clusters are connected from the
# UI. Rerun it after pulling changes to update. Needs Go.
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
config=${1:-${XDG_CONFIG_HOME:-$HOME/.config}/estui/config.yaml}
if [[ ! -f $config ]]; then
	echo "No config at $config: estui uses the defaults (port 8080) and keeps its state in that directory."
	mkdir -p -m 700 -- "$(dirname -- "$config")"
fi
config=$(realpath -m -- "$config")
bin_dir=$HOME/.local/bin
units=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user

echo "Building estui into $bin_dir"
mkdir -p "$bin_dir"
# Build beside the target, then rename: a running estui keeps its old binary.
(cd "$repo" && go build -trimpath -o "$bin_dir/.estui.new" .)
mv -f "$bin_dir/.estui.new" "$bin_dir/estui"

echo "Installing the user service (config: $config)"
install -Dm644 "$repo/deploy/systemd/estui.service" "$units/estui.service"
mkdir -p "$units/estui.service.d"
escaped=${config//\\/\\\\}
escaped=${escaped//\"/\\\"}
escaped=${escaped//%/%%} # systemd expands % specifiers
printf '[Service]\nEnvironment="ESTUI_CONFIG=%s"\n' "$escaped" >"$units/estui.service.d/config.conf"

systemctl --user daemon-reload
systemctl --user enable estui.service >/dev/null
if systemctl --user is-active --quiet estui.service; then
	echo "Restarting estui (a running migration stops at a resumable checkpoint)"
	systemctl --user restart estui.service
else
	systemctl --user start estui.service
fi
systemctl --user --no-pager --lines=5 status estui.service || true

if [[ $(loginctl show-user "$USER" --property=Linger --value 2>/dev/null) != yes ]]; then
	echo
	echo "estui starts when you log in. To start it at boot without logging in:"
	echo "  sudo loginctl enable-linger $USER"
fi
