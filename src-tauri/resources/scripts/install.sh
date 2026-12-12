#!/bin/bash
# ExitGuard privileged helper installer. Invoked by the app through an administrator prompt.
# usage: install.sh <helper-binary> <sing-box-binary> <rules-dir> <owner-uid>
set -euo pipefail

LABEL=com.exitguard.helper
INSTALL="/Library/PrivilegedHelperTools/$LABEL"
DATA="/Library/Application Support/ExitGuard"
PLIST="/Library/LaunchDaemons/$LABEL.plist"

HELPER_SRC="$1"; SINGBOX_SRC="$2"; RULES_SRC="$3"; OWNER_UID="$4"
[[ "$OWNER_UID" =~ ^[0-9]+$ ]] || { echo "invalid uid"; exit 1; }

launchctl bootout "system/$LABEL" 2>/dev/null || launchctl bootout system "$PLIST" 2>/dev/null || true
for _ in 1 2 3 4 5 6 7 8 9 10; do
  launchctl print "system/$LABEL" >/dev/null 2>&1 || break
  sleep 0.5
done

mkdir -p "$INSTALL" "$DATA/rules"
# Remove old binaries first so overwriting always gets fresh inodes (avoids macOS vnode signature cache kills).
rm -f "$INSTALL/exitguard-helper" "$INSTALL/sing-box"
install -m 755 -o root -g wheel "$HELPER_SRC" "$INSTALL/exitguard-helper"
install -m 755 -o root -g wheel "$SINGBOX_SRC" "$INSTALL/sing-box"
install -m 644 -o root -g wheel "$RULES_SRC"/*.srs "$DATA/rules/"
xattr -cr "$INSTALL" 2>/dev/null || true

echo "$OWNER_UID" > "$DATA/owner"
chown root:wheel "$DATA" "$DATA/owner" "$DATA/rules"
chmod 755 "$DATA" "$DATA/rules"
chmod 644 "$DATA/owner"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$INSTALL/exitguard-helper</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>$DATA/helper.log</string>
  <key>StandardOutPath</key><string>$DATA/helper.log</string>
</dict>
</plist>
EOF
chown root:wheel "$PLIST"
chmod 644 "$PLIST"

launchctl enable "system/$LABEL" 2>/dev/null || true
launchctl bootstrap system "$PLIST"
launchctl kickstart -k "system/$LABEL" 2>/dev/null || true
echo "installed"
