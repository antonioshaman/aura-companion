#!/usr/bin/env bash
# Run a whole browser scenario in one bounded unit so its daemon survives
# between commands and all of its children are reclaimed on exit.
set -euo pipefail

if (($# == 0)); then
  echo "Usage: scripts/aura-browser-check.sh <command> [args...]" >&2
  exit 2
fi

browser_check_user=$(id -un)
browser_check_command=$(type -P -- "$1")
shift

browser_check_sockets=$(mktemp -d)
trap 'rm -rf -- "$browser_check_sockets"' EXIT

sudo systemd-run --quiet --wait --pipe --collect \
  --uid="$browser_check_user" \
  --slice=aura-browser.slice \
  --working-directory="$PWD" \
  --property=Type=exec \
  --property=MemoryMax=1G \
  --property=MemorySwapMax=0 \
  --property=RuntimeMaxSec=5min \
  --property=KillMode=control-group \
  --setenv="PATH=$PATH" \
  --setenv="AGENT_BROWSER_SOCKET_DIR=$browser_check_sockets" \
  -- "$browser_check_command" "$@"
