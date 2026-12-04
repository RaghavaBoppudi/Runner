#!/bin/bash
# Runs Runner in the background on this Mac: starts at login, restarts if it crashes, and restarts itself whenever its
# files change (code, page files, the email template, .env), so edits are live within seconds without a commit.
# No editor or Terminal needs to stay open.
#
#   tools/runner-service.sh install     set it up (once), or again after moving the folder / changing Node
#   tools/runner-service.sh restart     restart by hand (rarely needed)
#   tools/runner-service.sh status      is it running?
#   tools/runner-service.sh logs        follow the output (Ctrl-C to leave)
#   tools/runner-service.sh uninstall   back to running it by hand with npm start
set -euo pipefail

LABEL=com.raghava.runner
TLABEL=com.raghava.runner-tunnel
TPLIST="$HOME/Library/LaunchAgents/$TLABEL.plist"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TOKEN_FILE="$ROOT/.tunnel-token"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGS="$HOME/Library/Logs/Runner"
DOMAIN="gui/$(id -u)"
HOOK="$ROOT/.git/hooks/post-commit"
MARK="# runner-service: restart after commit"

port() { local p; p="$(grep -E '^PORT=' "$ROOT/.env" 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '[:space:]"')"; echo "${p:-7892}"; }
# Load (or reload) a launch agent. bootout finishes in the background, so a bootstrap straight after it can fail with
# "5: Input/output error"; wait until the old one is really gone, and retry once before giving up with details.
load_agent() {
  local label="$1" plist="$2" i
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  for i in $(seq 1 50); do launchctl print "$DOMAIN/$label" >/dev/null 2>&1 || break; sleep 0.2; done
  launchctl enable "$DOMAIN/$label" 2>/dev/null || true
  if ! launchctl bootstrap "$DOMAIN" "$plist" 2>/dev/null; then
    sleep 2
    if ! launchctl bootstrap "$DOMAIN" "$plist"; then
      echo "Could not start $label. Details:"; plutil -lint "$plist"; launchctl print "$DOMAIN/$label" 2>&1 | head -20
      return 1
    fi
  fi
}

xml() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' <<<"$1"; }

case "${1:-}" in
install)
  NODE="$(command -v node || true)"
  [ -n "$NODE" ] || { echo "Node isn't on your PATH. Install it (brew install node) and run this again."; exit 1; }
  "$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' \
    || { echo "Runner needs Node 22.13 or newer; $NODE is $("$NODE" -v)."; exit 1; }
  if lsof -nP -iTCP:"$(port)" -sTCP:LISTEN >/dev/null 2>&1 \
     && ! launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    echo "Runner is already running somewhere (probably npm start in VSCodium). Stop that first, then run this again."; exit 1
  fi
  mkdir -p "$LOGS" "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$(xml "$NODE")</string><string>$(xml "$ROOT/src/index.js")</string></array>
  <key>WorkingDirectory</key><string>$(xml "$ROOT")</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$(xml "$(dirname "$NODE")"):/usr/bin:/bin:/usr/sbin:/sbin</string><key>RUNNER_SERVICE</key><string>1</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ExitTimeOut</key><integer>70</integer>
  <key>StandardOutPath</key><string>$(xml "$LOGS/runner.log")</string>
  <key>StandardErrorPath</key><string>$(xml "$LOGS/runner.log")</string>
</dict>
</plist>
PLIST
  plutil -lint "$PLIST" >/dev/null
  load_agent "$LABEL" "$PLIST"
  echo "Runner service loaded."

  # Older installs restarted after each commit; file changes do that now.
  if [ -f "$HOOK" ] && grep -qF "$MARK" "$HOOK"; then rm -f "$HOOK"; fi
  # The Cloudflare tunnel (runner.<your domain>), when its token is here: also at login, also restarted if it stops.
  if [ -f "$TOKEN_FILE" ]; then
    CFD="$(command -v cloudflared || true)"
    if [ -z "$CFD" ]; then
      echo "cloudflared isn't installed: run  brew install cloudflared  then this again. (Runner itself is running.)"
    else
      # launchd jobs can't read ~/Documents (macOS privacy), so the tunnel reads its own copy of the key from
      # ~/Library/Application Support/Runner, readable only by you. This install (run from Terminal) makes that copy.
      SUPPORT="$HOME/Library/Application Support/Runner"
      mkdir -p "$SUPPORT" && chmod 700 "$SUPPORT"
      (umask 077; cp "$TOKEN_FILE" "$SUPPORT/tunnel-token")
      chmod 600 "$TOKEN_FILE" "$SUPPORT/tunnel-token"
      cat > "$TPLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$TLABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>-c</string><string>TUNNEL_TOKEN="\$(cat '$(xml "$SUPPORT/tunnel-token")')" exec '$(xml "$CFD")' tunnel --no-autoupdate run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$(xml "$LOGS/tunnel.log")</string>
  <key>StandardErrorPath</key><string>$(xml "$LOGS/tunnel.log")</string>
</dict>
</plist>
PLIST
      plutil -lint "$TPLIST" >/dev/null
      load_agent "$TLABEL" "$TPLIST"
      echo "Tunnel running: https://$(grep -E '^PUBLIC_HOST=' "$ROOT/.env" | tail -1 | cut -d= -f2)"
    fi
  fi
  sleep 2
  echo "Runner is running in the background and starts at login. Open http://127.0.0.1:$(port)"
  echo "If macOS asks whether node may access your Documents or Desktop folder, click Allow (it reads the code and your resumes)."
  ;;
restart)
  launchctl kickstart -k "$DOMAIN/$LABEL"
  ;;
status)
  if launchctl print "$DOMAIN/$LABEL" >/tmp/runner-status.$$ 2>/dev/null; then
    grep -E '^[[:space:]]*(state|pid|last exit code) =' /tmp/runner-status.$$ | sed 's/^[[:space:]]*//'; rm -f /tmp/runner-status.$$
  else echo "Not installed. Run: tools/runner-service.sh install"; fi
  launchctl print "$DOMAIN/$TLABEL" 2>/dev/null | grep -E '^[[:space:]]*state =' | sed 's/^[[:space:]]*/tunnel /' || true
  ;;
logs)
  tail -n 50 -f "$LOGS/runner.log" "$LOGS/tunnel.log" 2>/dev/null || tail -n 50 -f "$LOGS/runner.log"
  ;;
uninstall)
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  launchctl bootout "$DOMAIN/$TLABEL" 2>/dev/null || true
  rm -f "$PLIST" "$TPLIST" "$HOME/Library/Application Support/Runner/tunnel-token"
  if [ -f "$HOOK" ] && grep -qF "$MARK" "$HOOK"; then rm -f "$HOOK"; fi
  echo "Removed. Start Runner by hand with npm start again."
  ;;
*)
  sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 1
  ;;
esac
