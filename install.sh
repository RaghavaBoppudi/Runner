#!/bin/bash
# Runner installer for macOS. One line, in Terminal:
#   curl -fsSL https://raw.githubusercontent.com/RaghavaBoppudi/Runner/main/install.sh | bash
#
# It checks for Homebrew, Git and Node 22+, installs what's missing with Homebrew, downloads Runner to ~/Runner (or
# updates it if it's already there), installs its packages, starts it in the background (at login too), and opens
# the setup page. Nothing needs sudo. Run it again any time: it picks up where it left off.
set -euo pipefail

DIR="${RUNNER_DIR:-$HOME/Runner}"
REPO="${RUNNER_REPO:-https://github.com/RaghavaBoppudi/Runner.git}"
say() { printf '\n\033[1m%s\033[0m\n' "$1"; }
fail() { printf '\n\033[31m%s\033[0m\n' "$1" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || fail "Runner's installer is for macOS. On other systems: git clone $REPO, npm install, npm start."

# Homebrew: Runner won't install it for you (it asks for your password); it tells you how.
if ! command -v brew >/dev/null 2>&1; then
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && eval "$("$b" shellenv)"; done
fi
command -v brew >/dev/null 2>&1 || fail "Homebrew is needed first. Install it from https://brew.sh, then run this again."

say "Checking Git and Node…"
command -v git >/dev/null 2>&1 || brew install git
node_ok() { command -v node >/dev/null 2>&1 && node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)'; }
node_ok || { brew install node; hash -r; }
node_ok || fail "Runner needs Node 22.13 or newer, and $(command -v node || echo node) is older. Update it (brew upgrade node) and run this again."

if [ -d "$DIR/.git" ]; then
  say "Updating Runner in $DIR…"
  git -C "$DIR" pull --ff-only --quiet || echo "Couldn't update (you may have changes of your own); using it as it is."
elif [ -e "$DIR" ]; then
  fail "$DIR already exists and isn't Runner. Move it, or run with RUNNER_DIR=/another/folder."
else
  say "Downloading Runner to $DIR…"
  git clone --quiet "$REPO" "$DIR"
fi

cd "$DIR"
say "Installing packages (the first time downloads a small on-device AI model too; a minute or two)…"
npm install --no-audit --no-fund --loglevel=error

# Remote access needs cloudflared; install it only if setup already saved a tunnel key.
if [ -f .tunnel-token ] && ! command -v cloudflared >/dev/null 2>&1; then
  say "Installing cloudflared for remote access…"
  brew install cloudflared
fi

say "Starting Runner in the background…"
tools/runner-service.sh install

PORT="$(grep -E '^PORT=' .env 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '[:space:]"')"
URL="http://127.0.0.1:${PORT:-7892}/"
for _ in $(seq 1 30); do curl -fsS -o /dev/null "$URL" 2>/dev/null && break; sleep 1; done
say "Runner is running at $URL"
[ -f .env ] && grep -qE '^(MAIL|GMAIL)_APP_PASSWORD=.+' .env || echo "Opening the setup page…"
open "$URL" || true
