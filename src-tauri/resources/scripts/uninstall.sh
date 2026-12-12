#!/bin/bash
# Removes the ExitGuard helper, releases the kill switch and restores DNS.
set -uo pipefail

LABEL=com.exitguard.helper
INSTALL="/Library/PrivilegedHelperTools/$LABEL"
DATA="/Library/Application Support/ExitGuard"
PLIST="/Library/LaunchDaemons/$LABEL.plist"

# Stopping the helper makes it stop the core and restore system DNS.
launchctl bootout "system/$LABEL" 2>/dev/null || true
sleep 1

pfctl -a com.apple/250.ExitGuard -F all 2>/dev/null || true
if [ -f "$DATA/state.json" ]; then
  TOKEN=$(/usr/bin/sed -n 's/.*"pf_token": *"\([0-9]*\)".*/\1/p' "$DATA/state.json" | head -1)
  [ -n "$TOKEN" ] && pfctl -X "$TOKEN" 2>/dev/null || true
fi

rm -f "$PLIST" "/var/run/$LABEL.sock"
rm -rf "$INSTALL" "$DATA"
echo "uninstalled"
