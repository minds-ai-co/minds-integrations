#!/usr/bin/env bash
# Bundle the shared minds_preference core into the Cog build context, then push (or only prepare).
#   apps/replicate/push.sh r8.im/<owner>/minds-audience-preference
#   apps/replicate/push.sh --prepare-only     # then: cd apps/replicate && cog predict ...
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
target="${1:?usage: apps/replicate/push.sh r8.im/<owner>/<model> | --prepare-only}"
rm -rf "$here/minds_preference"
cp -R "$here/../../packages/minds-preference-python/minds_preference" "$here/minds_preference"
find "$here/minds_preference" -name __pycache__ -prune -exec rm -rf {} +
if [ "$target" = "--prepare-only" ]; then
  echo "Prepared $here (shared core copied)."
  exit 0
fi
cd "$here"
cog push "$target"
