#!/usr/bin/env bash
# Builds the privileged helper and places it where Tauri's externalBin expects it.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"

PROFILE=debug
FLAGS=()
if [ "${1:-}" = "--release" ]; then PROFILE=release; FLAGS=(--release); fi

TRIPLE="$(rustc -vV | sed -n 's/^host: //p')"
cargo build -p exitguard-helper ${FLAGS[@]+"${FLAGS[@]}"}
mkdir -p src-tauri/binaries
cp "target/$PROFILE/exitguard-helper" "src-tauri/binaries/exitguard-helper-$TRIPLE"
echo "helper -> src-tauri/binaries/exitguard-helper-$TRIPLE"
