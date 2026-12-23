#!/usr/bin/env bash
# One tick of the platform worker on a principal's Mac (docs/mac-mini.md). launchd runs this hourly; it can also be run by hand.
# It reads the worker's secrets from a file OUTSIDE the repository that only this user can read, then runs `outbound mini tick`.
# It prints job ids, kinds and outcomes only, as the GitHub workflow does.
set -euo pipefail

ENV_FILE="${OUTBOUND_MINI_ENV:-$HOME/.valley-outbound/env}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"

[[ -f "$ENV_FILE" ]] || { echo "No environment file at $ENV_FILE. See docs/mac-mini.md." >&2; exit 78; }
case "$(cd "$(dirname "$ENV_FILE")" && pwd -P)/" in "$REPO"/*) echo "The environment file must not be inside the repository." >&2; exit 78;; esac
# The file holds the service key: refuse it if anyone but its owner can read it. (stat's flags differ between macOS and Linux.)
# GNU stat is tried first: its -f means something else and would succeed with the wrong answer. macOS stat rejects -c and falls through.
MODE="$(stat -c '%a' "$ENV_FILE" 2>/dev/null || stat -f '%Lp' "$ENV_FILE")"
[[ "$MODE" == "600" || "$MODE" == "400" ]] || { echo "$ENV_FILE is mode $MODE. Run: chmod 600 \"$ENV_FILE\"" >&2; exit 78; }

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

# launchd starts with a bare PATH: add the usual places Node and pdftotext live (Homebrew on Apple silicon and Intel).
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$REPO"
NEED="$(tr -d 'v[:space:]' < .nvmrc)"
HAVE="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo none)"
[[ "$HAVE" != "none" && "$HAVE" -ge "$NEED" ]] || { echo "Node $NEED or newer is needed (found: $HAVE)." >&2; exit 78; }

echo "== tick $(date -u +%Y-%m-%dT%H:%M:%SZ)"
exec node cli.mjs mini tick "$@"
