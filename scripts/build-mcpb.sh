#!/usr/bin/env bash
# Builds whatsapp-export-mcp.mcpb, the one-click Claude Desktop extension:
# compiled server + production dependencies + manifest.json + icon.png.
set -euo pipefail
cd "$(dirname "$0")/.."
test "$(node -p "require('./manifest.json').version")" = "$(node -p "require('./package.json').version")"
out="${1:-$PWD/whatsapp-export-mcp.mcpb}"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
npm run build
cp -R dist manifest.json icon.png package.json package-lock.json LICENSE README.md "$stage/"
(cd "$stage" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null)
npx -y @anthropic-ai/mcpb@2 pack "$stage" "$out"
