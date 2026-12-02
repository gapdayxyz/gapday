#!/bin/sh
# Runs every 2 minutes (systemd timer). Restarts the engine when the API stops answering twice in a row,
# or when the indexer has been stuck behind the chain for 15 minutes. Optional Telegram alert:
# put TELEGRAM_BOT_TOKEN=... and TELEGRAM_CHAT_ID=... in /etc/gapday/alert.env.
URL="${HEALTH_URL:-http://127.0.0.1:5880/api/health}"
STATE=/run/gapday-watchdog
mkdir -p "$STATE"
[ -f /etc/gapday/alert.env ] && . /etc/gapday/alert.env

alert() {
  logger -t gapday-watchdog "$1"
  if [ -n "$TELEGRAM_BOT_TOKEN" ] && [ -n "$TELEGRAM_CHAT_ID" ]; then
    curl -s -m 10 -o /dev/null "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
      --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" --data-urlencode "text=GAPDAY: $1" || true
  fi
}

BODY=$(curl -s -m 10 "$URL")
if [ -z "$BODY" ]; then
  N=$(( $(cat "$STATE/down" 2>/dev/null || echo 0) + 1 )); echo "$N" > "$STATE/down"
  if [ "$N" -ge 2 ]; then
    alert "API not answering ($N checks). Restarting the engine."
    systemctl restart gapday; echo 0 > "$STATE/down"; touch "$STATE/alerted"
  fi
  exit 0
fi
if [ "$(cat "$STATE/down" 2>/dev/null || echo 0)" -ge 1 ]; then echo 0 > "$STATE/down"; fi

case "$BODY" in
  *'"ok":true'*) rm -f "$STATE/stale_since"; [ -f "$STATE/alerted" ] && { alert "Back to normal."; rm -f "$STATE/alerted"; } ;;
  *)
    NOW=$(date +%s)
    [ -f "$STATE/stale_since" ] || echo "$NOW" > "$STATE/stale_since"
    SINCE=$(cat "$STATE/stale_since")
    if [ $((NOW - SINCE)) -ge 900 ]; then
      alert "Indexer behind the chain for 15 min. Restarting the engine."
      systemctl restart gapday; rm -f "$STATE/stale_since"; touch "$STATE/alerted"
    fi ;;
esac
exit 0
