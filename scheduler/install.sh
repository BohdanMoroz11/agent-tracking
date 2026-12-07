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
# Creates ~/.config/agent-tracking/repos if missing; add a repo to it when a
# project joins (RUNBOOK.md). Creates ~/.config/agent-tracking/dispatch-limit
# (how many unattended runs a day for each project; 0 turns them off) if missing. Removes the old
# digest timer, which the brief replaced.
set -euo pipefail

KIT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNITS="$HOME/.config/systemd/user"
CONF="$HOME/.config/agent-tracking"
REPOS="${AGENT_TRACKING_REPOS:-$CONF/repos}"

# A stable node: fnm's per-shell path disappears with the shell, so prefer its
# default alias, else the resolved binary.
NODE="$HOME/.local/share/fnm/aliases/default/bin/node"
[[ -x "$NODE" ]] || NODE="$(readlink -f "$(command -v node)")"
CLAUDE="$(command -v claude || true)"
[[ -x "$NODE" ]] || { echo "node not found" >&2; exit 1; }
[[ -n "$CLAUDE" ]] || { echo "claude not found on PATH" >&2; exit 1; }
RUN_PATH="$(dirname "$NODE"):$(dirname "$CLAUDE"):/usr/local/bin:/usr/bin:/bin"

mkdir -p "$UNITS" "$(dirname "$REPOS")"
if systemctl --user list-unit-files agent-tracking-digest.timer --no-legend 2>/dev/null | grep -q .; then
  systemctl --user disable --now agent-tracking-digest.timer || true
  rm -f "$UNITS"/agent-tracking-digest{.timer,.service,-failed.service}
  echo "removed the old digest timer"
fi
for unit in agent-tracking-{brief,dispatch}{,-failed}.service; do
  sed -e "s#%KIT%#$KIT#g" -e "s#%NODE%#$NODE#g" -e "s#%PATH%#$RUN_PATH#g" "$KIT/scheduler/$unit" > "$UNITS/$unit"
done
cp "$KIT"/scheduler/agent-tracking-{brief,dispatch}.timer "$UNITS/"
if [[ ! -e "$REPOS" ]]; then
  printf '# Repos the morning brief covers: owner/name [checkout] [title], one per line.\n' > "$REPOS"
  echo "created $REPOS — add owner/name lines to it"
fi
if [[ ! -e "$CONF/dispatch-limit" ]]; then
  cat > "$CONF/dispatch-limit" <<'EOF2'
# Unattended runs a day, for each project. 0 turns them off.
# For one project, add a line with its name and a number: myapp 4
2
EOF2
  echo "created $CONF/dispatch-limit: up to 2 unattended runs a day for each project (0 turns them off)"
fi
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
