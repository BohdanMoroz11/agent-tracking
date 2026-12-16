#!/usr/bin/env bash
# Tell the user on Telegram that a timer's service failed, with the log lines
# that say why. systemd runs this through OnFailure= on the brief, standup and
# dispatch services, so a broken timer is noticed the same day rather than days later.
#
#   notify-failure.sh <unit> "<what happened>"
#
# Needs ~/.config/agent-tracking/telegram.env (mode 600):
#   TELEGRAM_BOT_TOKEN=...
#   TELEGRAM_CHAT_ID=...
# Without it there is nothing to send with: it logs that and exits.
set -uo pipefail

UNIT="${1:-agent-tracking-brief.service}"
WHAT="${2:-the morning brief failed, so it was not sent}"
ENV_FILE="${AGENT_TRACKING_TELEGRAM_ENV:-$HOME/.config/agent-tracking/telegram.env}"
if [[ ! -r "$ENV_FILE" ]]; then
  echo "$WHAT, and $ENV_FILE is missing, so no alert was sent" >&2
  exit 0
fi
# shellcheck disable=SC1090
source "$ENV_FILE"

log=$(journalctl --user -u "$UNIT" --since "-15min" -o cat --no-pager 2>/dev/null | tail -8)
text="⚠️ agent-tracking on $(hostname): $WHAT.

${log:-no log lines found}

Check: journalctl --user -u $UNIT
Retry: systemctl --user start $UNIT"

curl -sS -o /dev/null -w '%{http_code}\n' "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
  --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" --data-urlencode "text=${text}"
