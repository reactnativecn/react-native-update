#!/usr/bin/env bash
# Installs the latest published react-native-update-cli into <dir> (default:
# react-native-update-cli under the current directory), laid out like a built
# checkout: package.json, lib/ and node_modules/ directly in it, which is what
# RNU_CLI_ROOT points at.
set -euo pipefail

CLI_DIR="${1:-react-native-update-cli}"
if [ -e "$CLI_DIR" ]; then
  echo "$CLI_DIR already exists; remove it first" >&2
  exit 1
fi
mkdir -p "$CLI_DIR"
cd "$CLI_DIR"

TARBALL="$(npm pack --silent react-native-update-cli@latest)"
tar -xzf "$TARBALL" --strip-components=1
rm "$TARBALL"

# The CLI lists node-hdiffpatch only as a dev dependency; the artifacts need
# it, at the version the CLI is tested with. Its prebuilt binaries are used,
# so install scripts (node-gyp rebuild) stay off.
HDIFF_RANGE="$(node -p "require('./package.json').devDependencies['node-hdiffpatch']")"
npm pkg delete devDependencies
npm install --ignore-scripts --no-package-lock --no-audit --no-fund \
  "node-hdiffpatch@$HDIFF_RANGE"

echo "Installed react-native-update-cli $(node -p "require('./package.json').version")"
