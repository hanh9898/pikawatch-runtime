#!/bin/sh
# Installs pikawatch without lifecycle scripts. Pins the Bun and engine versions.
set -eu
BUN_VERSION=1.4.5
PI_VERSION=1.8.0
CLAUDE_VERSION=2.1.352
if ! command -v bun >/dev/null 2>&1; then
  curl -fsSL https://bun.sh/install | BUN_INSTALL="$HOME/.bun" bash -s "bun-v${BUN_VERSION}"
fi
bun add -g --ignore-scripts pikawatch@0.1.0-dev.0
npm install -g --ignore-scripts "@earendil-works/pi-coding-agent@${PI_VERSION}"
npm install -g --ignore-scripts "@anthropic-ai/claude-code@${CLAUDE_VERSION}"
pikawatch --help
