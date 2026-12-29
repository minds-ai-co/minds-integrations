#!/bin/bash
set -eu
directory="/tmp/minds-figma-$(uuidgen)"
echo 'Verbinde Minds mit der Testumgebung …'
exec ssh -t -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
  -L "localhost:38473:$directory/bridge.sock" minds-tower \
  "cd ~/Projects/minds-integrations-worktrees/figma-integration/apps/creative-bridge && exec ~/.nvm/versions/node/v22.19.0/bin/node src/figma-local.js '$directory'"
