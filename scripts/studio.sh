#!/usr/bin/env bash
# AI Breakdown Studio: start | stop | status | url | run
#   start/stop/status use the systemd user unit when it is installed, else a background process with a pid file.
#   url prints the login link (it holds the secret token): only run it where nobody else can read the screen.
#   run stays in the foreground; the systemd unit uses it.
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
UNIT=ai-video-studio.service; ENV_SET="${STUDIO_DATA:-}${STUDIO_PORT:-}"
BUN="$(command -v bun || echo "${HOME}/.bun/bin/bun")"; [ -x "$BUN" ] || { echo "bun was not found: install it from https://bun.sh"; exit 1; }
# Bun reads .env here in the same way as the server, so this script and the server use the same port and data folder
{ read -r PORT; read -r DATA; read -r URL; } < <(cd "$ROOT" && "$BUN" -e 'const e = process.env, p = require("path"); console.log([e.STUDIO_PORT || 4481, p.resolve(e.STUDIO_DATA || p.join(e.XDG_DATA_HOME || p.join(e.HOME, ".local/share"), "ai-video-studio")), e.STUDIO_PUBLIC_URL || ""].join("\n"))')
PIDFILE="$DATA/server.pid"; LOG="$DATA/server.log"
unit() { [ -z "$ENV_SET" ] && [ -e "${HOME}/.config/systemd/user/$UNIT" ]; }
ticks() { sed 's/.*) //' "/proc/$1/stat" 2>/dev/null | cut -d' ' -f20; }
pid() { [ -f "$PIDFILE" ] || return 1; read -r p t < "$PIDFILE" && [ -n "$t" ] && [ "$(ticks "$p")" = "$t" ] && echo "$p"; } # the start time must match too, so a reused pid is never stopped
up() { [ "$(curl -s -o /dev/null -m 3 -w '%{http_code}' "http://127.0.0.1:$PORT/api/videos")" = 401 ]; }
case "${1:-}" in
  run) cd "$ROOT"; exec "$BUN" server/server.ts ;;
  start)
    if unit; then systemctl --user start "$UNIT"; elif p=$(pid); then echo "already running (pid $p)"; exit 0; else
      up && { echo "port $PORT is in use by another process"; exit 1; }
      mkdir -p "$DATA"; umask 077; cd "$ROOT"
      env -i HOME="$HOME" PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH" LANG=C.UTF-8 STUDIO_PORT="$PORT" STUDIO_DATA="$DATA" setsid "$BUN" server/server.ts >>"$LOG" 2>&1 </dev/null &
      p=$!; echo "$p $(ticks "$p")" > "$PIDFILE"
    fi
    for _ in $(seq 50); do up && { echo "running on http://127.0.0.1:$PORT"; exit 0; }; unit || pid >/dev/null || break; sleep 0.2; done; echo "did not start; see $LOG"; unit || tail -n 3 "$LOG"; exit 1 ;;
  stop)
    if unit; then systemctl --user stop "$UNIT"; echo stopped; elif p=$(pid); then kill "$p"; for _ in $(seq 100); do pid >/dev/null || { rm -f "$PIDFILE"; echo stopped; exit 0; }; sleep 0.2; done; echo "pid $p did not stop"; exit 1; else echo "not running"; fi ;;
  status) if up; then echo "running on http://127.0.0.1:$PORT"; else echo "not running"; exit 1; fi ;;
  url)
    [ -f "$DATA/token" ] || { echo "no token yet: start the Studio first"; exit 1; }
    echo "${URL:-http://127.0.0.1:$PORT}/login?token=$(cat "$DATA/token")" ;;
  *) echo "usage: studio.sh start|stop|status|url|run"; exit 2 ;;
esac
