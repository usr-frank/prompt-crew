#!/usr/bin/env bash
# Open Blender with the MCP bridge running on localhost:9876 so Claude can drive it live.
# Blender is launched with --online-mode for this session only (the add-on refuses to start without it);
# your saved preferences are not changed. Usage: npm run blender:mcp
set -euo pipefail

BLENDER="${BLENDER:-/Applications/Blender.app/Contents/MacOS/Blender}"
HERE="$(cd "$(dirname "$0")" && pwd)"

if lsof -iTCP:9876 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Something is already listening on 9876 (Blender MCP bridge is probably up)."
  exit 0
fi

nohup "$BLENDER" --online-mode --python "$HERE/start_mcp.py" >/dev/null 2>&1 &
echo "Launching Blender with the MCP bridge (localhost:9876)..."
for _ in $(seq 1 20); do
  sleep 1
  if lsof -iTCP:9876 -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Ready."
    exit 0
  fi
done
echo "Blender started but the bridge isn't listening yet; check Blender's add-on preferences."
