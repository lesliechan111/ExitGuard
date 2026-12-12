#!/usr/bin/env bash
# Downloads the sing-box core and CN rule-sets that get bundled with the app.
set -euo pipefail
cd "$(dirname "$0")/.."

SING_BOX_VERSION="${SING_BOX_VERSION:-1.14.8}"
ARCH="$(uname -m)"
case "$ARCH" in
  arm64) SB_ARCH=arm64; TRIPLE=aarch64-apple-darwin ;;
  x86_64) SB_ARCH=amd64; TRIPLE=x86_64-apple-darwin ;;
  *) echo "unsupported arch $ARCH"; exit 1 ;;
esac

mkdir -p src-tauri/binaries src-tauri/resources/rules

RULES_BASE="https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set"
GEOIP_BASE="https://raw.githubusercontent.com/SagerNet/sing-geoip/rule-set"
curl -fsSL "$RULES_BASE/geosite-cn.srs" -o src-tauri/resources/rules/geosite-cn.srs
curl -fsSL "$RULES_BASE/geosite-google.srs" -o src-tauri/resources/rules/geosite-google.srs
curl -fsSL "$RULES_BASE/geosite-category-ai-!cn.srs" -o src-tauri/resources/rules/geosite-ai.srs
curl -fsSL "$GEOIP_BASE/geoip-cn.srs" -o src-tauri/resources/rules/geoip-cn.srs
echo "rule-sets downloaded"

SB_BIN="src-tauri/binaries/sing-box-$TRIPLE"
if [ ! -x "$SB_BIN" ]; then
  TMP="$(mktemp -d)"
  NAME="sing-box-${SING_BOX_VERSION}-darwin-${SB_ARCH}"
  curl -fsSL "https://github.com/SagerNet/sing-box/releases/download/v${SING_BOX_VERSION}/${NAME}.tar.gz" -o "$TMP/sb.tgz"
  tar -xzf "$TMP/sb.tgz" -C "$TMP"
  cp "$TMP/$NAME/sing-box" "$SB_BIN"
  chmod +x "$SB_BIN"
  rm -rf "$TMP"
fi
"$SB_BIN" version | head -1
