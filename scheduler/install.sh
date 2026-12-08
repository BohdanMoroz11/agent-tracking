#!/usr/bin/env bash
# Install (or update) the two timers as systemd user units on this machine: the
# morning brief (08:00 Kyiv) and the unattended runs before it (02:00 Kyiv), both
# on workdays.
#
#   scheduler/install.sh
#
# Needs: systemd with user lingering on (`loginctl enable-linger $USER`), so the
# timer runs without a login session; node and claude installed for this user;
# ~/.config/agent-tracking/telegram.env (TELEGRAM_BOT_TOKEN=…, TELEGRAM_CHAT_ID=…).
# Creates the settings file ~/.config/agent-tracking/config from config.example if
# missing: the models, the limits of the unattended runs and the projects in
# priority order. Add a project to it when one joins (RUNBOOK.md). Removes the old
# digest timer, which the brief replaced.
set -euo pipefail

KIT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNITS="$HOME/.config/systemd/user"
CONF="$HOME/.config/agent-tracking"
CONFIG="${AGENT_TRACKING_CONFIG:-$CONF/config}"

# A stable node: fnm's per-shell path disappears with the shell, so prefer its
# default alias, else the resolved binary.
NODE="$HOME/.local/share/fnm/aliases/default/bin/node"
[[ -x "$NODE" ]] || NODE="$(readlink -f "$(command -v node)")"
CLAUDE="$(command -v claude || true)"
[[ -x "$NODE" ]] || { echo "node not found" >&2; exit 1; }
[[ -n "$CLAUDE" ]] || { echo "claude not found on PATH" >&2; exit 1; }
# Orca's command line, for `orca on` in the settings file.
ORCA="$(command -v orca || true)"
RUN_PATH="$(dirname "$NODE"):$(dirname "$CLAUDE")${ORCA:+:$(dirname "$ORCA")}:/usr/local/bin:/usr/bin:/bin"

mkdir -p "$UNITS" "$(dirname "$CONFIG")"
if systemctl --user list-unit-files agent-tracking-digest.timer --no-legend 2>/dev/null | grep -q .; then
  systemctl --user disable --now agent-tracking-digest.timer || true
  rm -f "$UNITS"/agent-tracking-digest{.timer,.service,-failed.service}
  echo "removed the old digest timer"
fi
for unit in agent-tracking-{brief,dispatch}{,-failed}.service; do
  sed -e "s#%KIT%#$KIT#g" -e "s#%NODE%#$NODE#g" -e "s#%PATH%#$RUN_PATH#g" "$KIT/scheduler/$unit" > "$UNITS/$unit"
done
cp "$KIT"/scheduler/agent-tracking-{brief,dispatch}.timer "$UNITS/"
if [[ ! -e "$CONFIG" ]]; then
  cp "$KIT/scheduler/config.example" "$CONFIG"
  if [[ -e "$CONF/repos" ]]; then
    # An install from before the settings file: its repos list becomes the projects, 2 runs a day each.
    sed -e 's/#.*//' -e '/^[[:space:]]*$/d' -e 's/^[[:space:]]*\([^[:space:]]*\)/\1 2/' "$CONF/repos" >> "$CONFIG"
    rm -f "$CONF/repos" "$CONF/dispatch-limit"
    echo "created $CONFIG from the old repos list (now removed): check the order of the projects, the first goes first"
  else
    echo "created $CONFIG: add a line per project to it (owner/name and its runs a day)"
  fi
fi
[[ -n "$ORCA" ]] || ! grep -qE '^orca[[:space:]]+on' "$CONFIG" || echo "warning: the settings file says 'orca on', but orca is not on PATH: set it to off, or install Orca's command line and run this again"
[[ -r "$CONF/telegram.env" ]] || echo "warning: no $CONF/telegram.env, so the brief cannot be sent and a failure sends no alert"

[[ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" == yes ]] ||
  echo "warning: lingering is off, so the timer only runs while you are logged in (loginctl enable-linger $USER)"
systemctl --user daemon-reload
systemctl --user enable --now agent-tracking-brief.timer agent-tracking-dispatch.timer
systemctl --user list-timers 'agent-tracking-*' --no-pager
echo "Test the brief the way the timer runs it (this runs the agents and sends the brief):"
echo "  systemctl --user start agent-tracking-brief.service && journalctl --user -u agent-tracking-brief.service -n 20 -o cat"
echo "See what the unattended runs would start tonight (this starts nothing):"
echo "  node $KIT/dispatch/dispatch.mjs"
