#!/usr/bin/env bash
# Ship a finished change: check, commit, push, install.
#   services/desktop/ship.sh "feat: short subject" ["body, one paragraph per extra argument" ...]
#   services/desktop/ship.sh -F message.txt        # whole commit message from a file
# Steps: typecheck + lint -> git add -A + commit -> git push -> services/desktop/install.sh
# Nothing to commit? It still pushes (if ahead) and re-installs. Stops at the first failure.
# SHIP_TRAILER overrides the commit trailer (default: Co-Authored-By: Claude).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
cd "$repo"

# Node may only be on PATH through nvm (non-interactive shells).
if ! command -v npm >/dev/null; then
  node_bin="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | tail -1 || true)"
  [ -n "$node_bin" ] && export PATH="$node_bin:$PATH"
fi

trailer="${SHIP_TRAILER:-Co-Authored-By: Claude <noreply@anthropic.com>}"
if [ "${1:-}" = "-F" ]; then
  msg="$(cat "${2:?-F needs a file}")"
elif [ $# -ge 1 ]; then
  msg="$1"; shift
  for para in "$@"; do msg="$msg"$'\n\n'"$para"; done
else
  msg=""
fi

echo "==> checks"
(cd apps/desktop && npm run typecheck && npm run lint)

echo "==> commit"
git add -A
if git diff --cached --quiet; then
  echo "nothing to commit"
else
  [ -n "$msg" ] || { echo "no commit message given" >&2; exit 1; }
  git commit -q -m "$msg"$'\n\n'"$trailer"
  git log --oneline -1
fi

echo "==> push"
git push

echo "==> install"
"$here/install.sh"
echo "==> shipped: $(git log --oneline -1)"
