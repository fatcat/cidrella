#!/bin/bash
set -euo pipefail

# Anchor CWD to / so we never depend on the invoker's working directory.
# Rollback wipes slots in the same way update.sh does, so the same CWD
# unlinking risk applies. See the note in update.sh for the incident.
cd / 2>/dev/null || true

# ═══════════════════════════════════════════════════════════
# CIDRella Rollback
# Standalone rollback script, does NOT depend on CIDRella code,
# network, or DNS resolution.
#
# Restores the previous (inactive) slot and the pre-update
# database snapshot.
#
# Usage:
#   cidrella-rollback              # interactive
#   cidrella-rollback --yes        # non-interactive (for scripts)
#   cidrella-rollback --list       # show what would be restored
#   cidrella-rollback --force      # roll back to a release without the
#                                  # PowerDNS + Kea stack while it serves
#
# This script is copied from the CURRENTLY RUNNING version into
# /usr/local/bin/ at the start of every update, so it's always
# the last known-good rollback logic even if the new update fails.
# The exception is an update from a release older than 0.7.0,
# which cannot undo 0.7.0's daemon accounts: the new release's
# copy is installed then (update.sh, SEC-070-10).
# ═══════════════════════════════════════════════════════════

INSTALL_LINK="/opt/cidrella"
SLOT_A="/opt/cidrella-a"
SLOT_B="/opt/cidrella-b"
DATA_DIR="/var/lib/cidrella"
SNAPSHOT_DIR="${DATA_DIR}/snapshots/pre-update"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
BOLD='\033[1m'
NC='\033[0m'

info()  { echo -e "${BLUE}[INFO]${NC} $*"; }
ok()    { echo -e "${GREEN}[OK]${NC} $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $*"; }
err()   { echo -e "${RED}[ERROR]${NC} $*" >&2; }

# The data directory steps run as the service user, as lib/data-dir.sh does
# for update.sh: the directory is that user's, and a link it put there must
# not be followed as root (SEC-070-03). Inline because rollback must stay
# standalone; keep it identical in effect to as_service_user there.
as_service_user() {
  if [ "$(id -u)" -ne 0 ] || ! id cidrella >/dev/null 2>&1; then
    "$@"
    return
  fi
  setpriv --reuid=cidrella --regid=cidrella --init-groups -- "$@"
}

# Minimal inline JSONL event emitter, rollback MUST stay standalone, so
# we deliberately do not source scripts/lib/log.sh here. This produces the
# same JSONL format as lib/log.sh for consistent downstream parsing.
emit_event() {
  local phase="${1:-unknown}" event="${2:-unknown}"
  shift 2 2>/dev/null || true
  local ts data="" sep="" kv k v v_esc
  ts=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  for kv in "$@"; do
    k="${kv%%=*}"; v="${kv#*=}"
    v_esc=$(printf '%s' "$v" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\000-\037')
    data="${data}${sep}\"${k}\":\"${v_esc}\""; sep=","
  done
  local line="{\"ts\":\"${ts}\",\"phase\":\"${phase}\",\"event\":\"${event}\",\"data\":{${data}}}"
  local dir="${CIDRELLA_EVENT_LOG_DIR:-/var/lib/cidrella}"
  if [ -d "$dir" ] && [ -w "$dir" ]; then
    printf '%s\n' "$line" | as_service_user sh -c 'umask 027; exec cat >> "$1"' _ "$dir/events.jsonl" 2>/dev/null || true
  fi
}

# ─── Node resolver ────────────────────────────────────────
# Rollback must be standalone, no dependence on the installation being
# rolled back. Inline the bundled-runtime check so this script stays
# self-contained even if /usr/local/bin/cidrella-node was wiped.
# MUST stay a copy: this script sources nothing on purpose (see above), so it
# cannot use resolve_node from lib/slots.sh. It is kept deliberately identical
# in behavior to that one, and scripts/test-harness/resolve-node-differential.sh
# asserts the two agree. If you change one, change both.
# See REVIEW.md, duplicate-logic audit #33.
resolve_node() {
  local slot="${1:-}"
  local candidate
  for candidate in \
    "${slot:+$slot/runtime/node/bin/node}" \
    "/opt/cidrella/runtime/node/bin/node" \
    "/usr/local/bin/cidrella-node"
  do
    [ -n "$candidate" ] && [ -x "$candidate" ] && { printf '%s\n' "$candidate"; return 0; }
  done
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  return 1
}

AUTO_YES=false
LIST_ONLY=false
FORCE=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --yes|-y) AUTO_YES=true; shift ;;
    --list|-l) LIST_ONLY=true; shift ;;
    --force) FORCE=true; shift ;;
    -h|--help)
      cat <<USAGE
Usage: cidrella-rollback [--yes|--list|--force]

Restores the previous CIDRella slot and the pre-update database snapshot.

  --yes, -y   Non-interactive, assume yes
  --list, -l  Show what would be restored without doing anything
  --force     Roll back to a release that predates the PowerDNS + Kea stack
              while that stack serves: it is stopped and dnsmasq started,
              and the leases Kea holds are lost
USAGE
      exit 0
      ;;
    *) err "Unknown argument: $1"; exit 1 ;;
  esac
done

# ─── Preflight ────────────────────────────────────────────

if [ "$(id -u)" -ne 0 ]; then
  err "This script must be run as root (or with sudo)."
  exit 1
fi

if [ ! -L "$INSTALL_LINK" ]; then
  err "$INSTALL_LINK is not a symlink, A/B rollback not available."
  err "This installation predates the A/B update system."
  err "Look for backup directories: ls -la /opt/cidrella.bak-*"
  exit 1
fi

# Detect active and inactive slot
ACTIVE_SLOT="$(readlink -f "$INSTALL_LINK")"
case "$ACTIVE_SLOT" in
  "$SLOT_A") INACTIVE_SLOT="$SLOT_B" ;;
  "$SLOT_B") INACTIVE_SLOT="$SLOT_A" ;;
  *) err "Active slot is not slot-a or slot-b: $ACTIVE_SLOT"; exit 1 ;;
esac

if [ ! -d "$INACTIVE_SLOT" ]; then
  err "Previous slot does not exist: $INACTIVE_SLOT"
  err "There is nothing to roll back to."
  exit 1
fi

# Read versions
read_version() {
  local dir="$1"
  if [ -f "$dir/package.json" ]; then
    local node_bin
    # resolve_node can now return nonzero instead of an untested path, so guard
    # it: under set -e a bare assignment from a failing substitution aborts.
    node_bin=$(resolve_node "$dir" || true)
    if [ -n "$node_bin" ]; then
      "$node_bin" -e "console.log(require('$dir/package.json').version)" 2>/dev/null || echo "unknown"
    else
      # No node anywhere. Fall back to reading the file directly rather than
      # reporting "unknown", which is what read_slot_version does in lib/slots.sh.
      sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$dir/package.json" | head -n 1
    fi
  else
    echo "unknown"
  fi
}

ACTIVE_VERSION=$(read_version "$ACTIVE_SLOT")
INACTIVE_VERSION=$(read_version "$INACTIVE_SLOT")

# The stack serving now (written by CIDRella at boot and on a switch). A
# release older than the stack setting knows only dnsmasq and would leave
# DNS and DHCP down, so rolling back to one from the PowerDNS + Kea stack
# needs --force, which hands the host back to dnsmasq first.
STACK_FILE="$DATA_DIR/runtime/backend-stack"
CURRENT_STACK=dnsmasq
[ -f "$STACK_FILE" ] && CURRENT_STACK=$(head -n 1 "$STACK_FILE")
STACK_HANDBACK=false
if [ "$CURRENT_STACK" = "pdns-kea" ] && [ ! -f "$INACTIVE_SLOT/server/src/services/stack-switch.js" ]; then
  if [ "$FORCE" != true ] && [ "$LIST_ONLY" != true ]; then
    err "PowerDNS + Kea serves DNS and DHCP, and v${INACTIVE_VERSION} only knows dnsmasq."
    err "Switch back to dnsmasq first (Settings > General > Servers), then roll back,"
    err "or run again with --force: dnsmasq takes over and the leases Kea holds are lost."
    emit_event rollback fail reason=stack-unsupported "to=$INACTIVE_VERSION"
    exit 1
  fi
  STACK_HANDBACK=true
fi

# Check snapshot availability
HAS_SNAPSHOT=false
if [ -f "$SNAPSHOT_DIR/cidrella.db" ]; then
  HAS_SNAPSHOT=true
fi

# ─── Summary ──────────────────────────────────────────────

echo ""
echo -e "${BOLD}=== CIDRella Rollback ===${NC}"
echo ""
echo -e "  Currently active:  ${BOLD}v${ACTIVE_VERSION}${NC}  (${ACTIVE_SLOT})"
echo -e "  Will restore:      ${BOLD}v${INACTIVE_VERSION}${NC}  (${INACTIVE_SLOT})"
echo ""
if [ "$HAS_SNAPSHOT" = true ]; then
  SNAPSHOT_AGE=$(stat -c %y "$SNAPSHOT_DIR/cidrella.db" 2>/dev/null | cut -d. -f1)
  echo -e "  DB snapshot:       ${GREEN}available${NC} (${SNAPSHOT_AGE})"
  echo "                     cidrella.db + analytics.duckdb will be restored"
else
  echo -e "  DB snapshot:       ${YELLOW}NOT FOUND${NC}"
  echo "                     Database will NOT be rolled back, schema mismatches may occur."
fi
echo ""

if [ "$LIST_ONLY" = true ]; then
  exit 0
fi

# Confirm
if [ "$AUTO_YES" = false ]; then
  read -rp "$(echo -e "${BOLD}Proceed with rollback? [y/N]:${NC} ")" yn
  yn="${yn:-n}"
  case "$yn" in
    [Yy]*) ;;
    *) info "Rollback cancelled."; emit_event rollback skip reason=user-cancel; exit 0 ;;
  esac
fi

# ─── Execute rollback ─────────────────────────────────────

emit_event rollback start "from=$ACTIVE_VERSION" "to=$INACTIVE_VERSION" "has_snapshot=$HAS_SNAPSHOT"
info "Stopping CIDRella..."
systemctl stop cidrella || warn "cidrella service was not running"

# The DNS proxy keeps answering through the rollback, but it reads the
# database the snapshot is copied over: have it close it (SIGUSR2) until the
# restored web app says hello.
if [ "$HAS_SNAPSHOT" = true ] && systemctl is-active --quiet cidrella-dns-proxy 2>/dev/null; then
  systemctl kill -s SIGUSR2 cidrella-dns-proxy 2>/dev/null || true
  sleep 1
fi

# Restore DB snapshot first (while service is down)
if [ "$HAS_SNAPSHOT" = true ]; then
  info "Restoring database snapshot..."
  # Copy snapshot back; include WAL files
  # --remove-destination replaces a link at the target instead of writing through it.
  as_service_user cp -a --remove-destination "$SNAPSHOT_DIR/cidrella.db" "$DATA_DIR/cidrella.db"
  [ -f "$SNAPSHOT_DIR/cidrella.db-wal" ] && as_service_user cp -a --remove-destination "$SNAPSHOT_DIR/cidrella.db-wal" "$DATA_DIR/cidrella.db-wal" || as_service_user rm -f "$DATA_DIR/cidrella.db-wal"
  [ -f "$SNAPSHOT_DIR/cidrella.db-shm" ] && as_service_user cp -a --remove-destination "$SNAPSHOT_DIR/cidrella.db-shm" "$DATA_DIR/cidrella.db-shm" || as_service_user rm -f "$DATA_DIR/cidrella.db-shm"
  if [ -f "$SNAPSHOT_DIR/analytics.duckdb" ]; then
    as_service_user cp -a --remove-destination "$SNAPSHOT_DIR/analytics.duckdb" "$DATA_DIR/analytics.duckdb"
  fi
  ok "Database snapshot restored."
  emit_event rollback pass phase=db-restore "dir=$SNAPSHOT_DIR"
fi

info "Swapping symlink: $INSTALL_LINK -> $INACTIVE_SLOT"
ln -sfn "$INACTIVE_SLOT" "$INSTALL_LINK"
emit_event rollback pass phase=symlink-swap "active_slot=$INACTIVE_SLOT"

# The DNS proxy's unit goes back to the one the restored release ships: its
# code expects that unit's account and directory (0.7.0 changed both). Kept
# here, not in a library: this script runs on its own.
_proxy_unit_restored=false
_proxy_unit_src="$INACTIVE_SLOT/scripts/systemd/cidrella-dns-proxy.service"
_proxy_unit_dst=/etc/systemd/system/cidrella-dns-proxy.service
if [ -f "$_proxy_unit_src" ] && [ -f "$_proxy_unit_dst" ] && ! cmp -s "$_proxy_unit_src" "$_proxy_unit_dst"; then
  install -m 0644 -o root -g root "$_proxy_unit_src" "$_proxy_unit_dst.new" && mv -f "$_proxy_unit_dst.new" "$_proxy_unit_dst" &&
    _proxy_unit_restored=true
fi

# The same for the DNS and DHCP daemons' units: 0.7.0 runs PowerDNS, Kea and
# radvd as accounts of their own (SEC-070-10), and a release from before it
# runs them as cidrella. The service user stays in their groups, so the files
# they made stay usable. Kea's run/ is 0750 and its account's own, so the Kea
# the restored unit runs (cidrella-kea from 0.7.0, cidrella before) cannot
# write its pid into one the other made: removed then, and the restored
# unit makes it again (rm never follows a link it is given). Either way: a
# release before 0.7.0 makes it again as cidrella, and rolling back into
# 0.7.0 from one finds it so.
_daemon_units_restored=()
for _unit in cidrella-pdns-auth.service cidrella-pdns-recursor.service cidrella-kea@.service cidrella-radvd.service; do
  _src="$INACTIVE_SLOT/scripts/systemd/$_unit"
  _dst="/etc/systemd/system/$_unit"
  if [ -f "$_src" ] && [ -f "$_dst" ] && ! cmp -s "$_src" "$_dst"; then
    install -m 0644 -o root -g root "$_src" "$_dst.new" && mv -f "$_dst.new" "$_dst" &&
      _daemon_units_restored+=("$_unit")
  fi
done
if [ ${#_daemon_units_restored[@]} -gt 0 ]; then
  _kea_user=$(sed -n 's/^User=//p' "$INACTIVE_SLOT/scripts/systemd/cidrella-kea@.service" 2>/dev/null | head -n 1)
  _kea_run="${DATA_DIR:-/var/lib/cidrella}/kea/run"
  if [ -d "$_kea_run" ] && [ ! -L "$_kea_run" ] && [ "$(stat -c %U "$_kea_run")" != "${_kea_user:-cidrella}" ]; then
    rm -rf -- "$_kea_run"
  fi
fi

info "Reloading systemd..."
systemctl daemon-reload
if [ ${#_daemon_units_restored[@]} -gt 0 ]; then
  systemctl try-restart cidrella-pdns-auth cidrella-pdns-recursor 'cidrella-kea@*' cidrella-radvd 2>/dev/null ||
    warn "A DNS or DHCP daemon did not restart; the web app restarts it when it serves"
fi

# The processes of their own a release may or may not have: the DNS proxy
# and the privileged helper. A release from before one does its job in the
# web app (and the proxy would fight it over port 53), so it is stopped. One
# that has it keeps it running; the restored web app restarts it if its code
# differs.
for _process in dns-proxy helper; do
  if systemctl list-unit-files "cidrella-${_process}.service" >/dev/null 2>&1; then
    if [ -f "$INACTIVE_SLOT/server/src/${_process}/main.js" ]; then
      systemctl reset-failed "cidrella-${_process}" 2>/dev/null || true
      # A proxy whose unit was just put back runs under the old one until
      # restarted.
      if [ "$_process" = dns-proxy ] && [ "$_proxy_unit_restored" = true ]; then
        systemctl restart cidrella-dns-proxy 2>/dev/null || warn "cidrella-dns-proxy did not restart; see journalctl -u cidrella-dns-proxy"
        continue
      fi
      systemctl start "cidrella-${_process}" 2>/dev/null || warn "cidrella-${_process} did not start; see journalctl -u cidrella-${_process}"
    else
      systemctl stop "cidrella-${_process}" 2>/dev/null || true
    fi
  fi
done

if [ "$STACK_HANDBACK" = true ]; then
  info "Handing DNS and DHCP back to dnsmasq..."
  for unit in cidrella-pdns-recursor cidrella-pdns-auth cidrella-kea@dhcp4 cidrella-kea@dhcp6 cidrella-radvd; do
    systemctl stop "$unit" 2>/dev/null || true
  done
  as_service_user rm -f "$DATA_DIR/runtime/dnsmasq.disabled" "$STACK_FILE"
  systemctl start cidrella-dnsmasq || warn "cidrella-dnsmasq did not start; see journalctl -u cidrella-dnsmasq"
  emit_event rollback pass phase=stack-handback stack=dnsmasq
fi

info "Starting CIDRella..."
# Clear the start-limit counter first. This script is run precisely when the
# active version is broken, and a broken version has usually been crashlooping
# under Restart=always, burning StartLimitBurst=5 per StartLimitIntervalSec=60.
# Once that budget is gone systemd refuses the next start with "Start request
# repeated too quickly", and it refuses it for the GOOD slot too, because the
# limit belongs to the UNIT and not to the code the symlink points at. This is
# the manual last line of defense, so it must not be defeated by a rate limit
# the broken version burned through. Observed on testerella 2026-08-19.
systemctl reset-failed cidrella 2>/dev/null || true

# Not fatal: this script runs under `set -euo pipefail`, so a bare start that
# fails would abort here and skip both the readiness wait below and the
# operator-facing failure message that tells them what to do next. Let the
# check below decide.
if ! systemctl start cidrella; then
  warn "systemctl start returned non-zero, checking service state below"
fi

# Wait for the service to answer. Active is not enough: a release that cannot
# start its server falls back to Safe Mode, which keeps the unit active and
# answers /api/health with 503. The ports are whatever the main process
# listens on (Safe Mode takes the same ones), read from ss rather than worked
# out, since this script runs without the release's code. Any process in the
# unit counts: the launcher serves Safe Mode, its child the real server.
web_ports() {
  local cg pids
  cg=$(systemctl show -p ControlGroup --value cidrella 2>/dev/null || true)
  [ -n "$cg" ] && [ -r "/sys/fs/cgroup$cg/cgroup.procs" ] || return 0
  pids=$(paste -sd'|' "/sys/fs/cgroup$cg/cgroup.procs")
  [ -n "$pids" ] || return 0
  ss -tlnpH 2>/dev/null | grep -E "pid=($pids)," | awk '{print $4}' | sed 's/.*://' | sort -u
}
answers_healthy() {
  local port
  for port in $(web_ports); do
    [ "$(curl -sk -o /dev/null -m 3 -w '%{http_code}' "https://127.0.0.1:$port/api/health" 2>/dev/null)" = 200 ] && return 0
  done
  return 1
}
info "Waiting for service to start..."
HEALTHY=false
for _ in $(seq 1 60); do
  if systemctl is-active --quiet cidrella && answers_healthy; then
    HEALTHY=true
    break
  fi
  sleep 1
done

if [ "$HEALTHY" != true ] && systemctl is-active --quiet cidrella; then
  err "CIDRella v${INACTIVE_VERSION} started but does not answer healthy: it may be in Safe Mode."
  err "Check: journalctl -u cidrella -n 50"
  emit_event rollback end result=unhealthy "restored_version=$INACTIVE_VERSION"
  exit 1
fi

if [ "$HEALTHY" = true ]; then
  # PartOf= stopped it along with cidrella, and starting cidrella does not bring
  # it back. Not fatal: DNS, DHCP and the web app are up without it.
  if systemctl is-enabled --quiet cidrella-anomaly 2>/dev/null; then
    systemctl reset-failed cidrella-anomaly 2>/dev/null || true
    systemctl start cidrella-anomaly 2>/dev/null || warn "cidrella-anomaly did not start; see journalctl -u cidrella-anomaly"
  fi
  # The DNS and DHCP daemons of the stack that serves now: the web app
  # answering says nothing of them (ROLLBACK-01). Watched for longer than
  # their RestartSec (3 s), so a crashloop shows: failed, waiting to restart,
  # or restarted by systemd in the meantime. One the restored release does
  # not run stays inactive and is left out.
  info "Checking the DNS and DHCP daemons..."
  case "$(head -n 1 "$STACK_FILE" 2>/dev/null || true)" in
    pdns-kea) _daemons=(cidrella-pdns-auth cidrella-pdns-recursor cidrella-kea@dhcp4 cidrella-kea@dhcp6 cidrella-radvd) ;;
    *) _daemons=(cidrella-dnsmasq) ;;
  esac
  unit_restarts() { systemctl show -p NRestarts --value "$1.service" 2>/dev/null || echo 0; }
  declare -A _restarts_before=() _failing=()
  for _unit in "${_daemons[@]}"; do _restarts_before[$_unit]=$(unit_restarts "$_unit"); done
  for _ in $(seq 1 15); do
    for _unit in "${_daemons[@]}"; do
      case "$(systemctl show -p ActiveState -p SubState --value "$_unit.service" 2>/dev/null | paste -sd/)" in
        failed/* | */auto-restart) _failing[$_unit]=1 ;;
      esac
    done
    sleep 1
  done
  FAILING_DAEMONS=()
  for _unit in "${_daemons[@]}"; do
    [ "$(unit_restarts "$_unit")" = "${_restarts_before[$_unit]}" ] || _failing[$_unit]=1
    [ -z "${_failing[$_unit]:-}" ] || FAILING_DAEMONS+=("$_unit")
  done
  if [ ${#FAILING_DAEMONS[@]} -gt 0 ]; then
    err "Rolled back to v${INACTIVE_VERSION}, and it answers, but a DNS or DHCP daemon is failing: ${FAILING_DAEMONS[*]}"
    for _unit in "${FAILING_DAEMONS[@]}"; do err "Check: journalctl -u $_unit -n 50"; done
    emit_event rollback end result=daemon-failing "restored_version=$INACTIVE_VERSION" "units=${FAILING_DAEMONS[*]}"
    exit 1
  fi
  echo ""
  ok "Rollback complete. CIDRella v${INACTIVE_VERSION} is running."
  echo ""
  echo -e "  ${BOLD}Active slot:${NC}  $(readlink "$INSTALL_LINK")"
  echo -e "  ${BOLD}Version:${NC}      v${INACTIVE_VERSION}"
  echo -e "  ${BOLD}Logs:${NC}         journalctl -u cidrella -f"
  echo ""
  emit_event rollback end result=success "restored_version=$INACTIVE_VERSION"
else
  err "CIDRella failed to start after rollback!"
  err "Check: journalctl -u cidrella -n 50"
  emit_event rollback end result=service-not-active "restored_version=$INACTIVE_VERSION"
  exit 1
fi
