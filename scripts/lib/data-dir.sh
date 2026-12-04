#!/usr/bin/env bash
# Data directory steps a root script takes (SEC-070-03).
#
# /var/lib/cidrella belongs to the service user, so any process running as
# that user can replace a name in it with a symlink. A root script that
# writes, copies over, reads or changes the mode of a path there would follow
# the link to any file on the host. These run the step as the service user
# instead: a link it planted then reaches only what it could reach already.
# Run unprivileged, or before the user exists (install), they run as is.

if [ "${__CIDRELLA_DATA_DIR_LIB_LOADED:-}" = "1" ]; then
  return 0 2>/dev/null || exit 0
fi
__CIDRELLA_DATA_DIR_LIB_LOADED=1

CIDRELLA_SERVICE_USER="${CIDRELLA_SERVICE_USER:-cidrella}"

# as_service_user CMD [ARGS...]: run CMD as the service user. setpriv execs,
# so signals and an ignored SIGTERM reach CMD as they would reach a child.
as_service_user() {
  if [ "$(id -u)" -ne 0 ] || ! id "$CIDRELLA_SERVICE_USER" >/dev/null 2>&1; then
    "$@"
    return
  fi
  setpriv --reuid="$CIDRELLA_SERVICE_USER" --regid="$CIDRELLA_SERVICE_USER" --init-groups -- "$@"
}

# write_data_file FILE: FILE becomes stdin. Written beside it and renamed over
# it, so a link at FILE is replaced, not followed, and the old file's owner
# does not matter.
# Readable by the service user's group alone, like what the web app writes
# (SEC-070-12).
write_data_file() {
  as_service_user sh -c 'umask 027; tmp="$1.$$.tmp"; cat > "$tmp" && mv -f "$tmp" "$1"' _ "$1"
}

# append_data_file FILE: stdin is added to the end of FILE, made when missing
# as write_data_file makes it.
append_data_file() {
  as_service_user sh -c 'umask 027; exec cat >> "$1"' _ "$1"
}

# make_data_dir DIR: DIR under the data directory, made by the service user
# with mode 0750 when it is new. Never `install -d -o` as root: it follows a
# link at DIR and hands the target to the service user.
make_data_dir() {
  as_service_user mkdir -p -m 0750 "$1"
}

# prepare_daemon_access ACCOUNT DIR [RUN_DIR]: a DNS or DHCP daemon that runs
# as its own account (SEC-070-10: cidrella-pdns, cidrella-kea, cidrella-radvd),
# outside group cidrella, so it cannot reach the privileged helper's socket.
# ensure_service_user made the account first. Its directory DIR stays the web
# app's, with the daemon's group, setgid: the web app's account joins that
# group, and what either makes there (the units' UMask 0007) the other may
# read and write. Everything the web app owns in DIR takes the group and its
# write. RUN_DIR, when given, is the daemon's own (Kea wants its socket
# directory 0750 or stricter): one the web app made, as releases before
# 0.7.0 did, is removed, and the unit makes it again as the daemon. It holds
# a pid and a lock file, nothing kept. Every step in the data directory runs
# as the service user, and only on what it owns: never through a link.
prepare_daemon_access() {
  local account="${1:?account required}"
  local dir="${2:?directory required}"
  local run_dir="${3:-}"
  if ! id -nG "$CIDRELLA_SERVICE_USER" 2>/dev/null | tr ' ' '\n' | grep -qx "$account"; then
    usermod -aG "$account" "$CIDRELLA_SERVICE_USER" || return 1
  fi
  # From /: find, as the service user, must be able to return to where it
  # started (root's home is closed to it).
  (
    cd / || exit 1
    as_service_user mkdir -p "$dir" || exit 1
    if [ -n "$run_dir" ] &&
      [ -n "$(as_service_user find "$run_dir" -maxdepth 0 -type d -user "$CIDRELLA_SERVICE_USER" 2>/dev/null)" ]; then
      as_service_user rm -rf -- "$run_dir" || exit 1
    fi
    as_service_user find "$dir" -user "$CIDRELLA_SERVICE_USER" ! -type l -exec chgrp "$account" {} + || exit 1
    as_service_user find "$dir" -user "$CIDRELLA_SERVICE_USER" -type d -exec chmod g+rwxs {} + || exit 1
    as_service_user find "$dir" -user "$CIDRELLA_SERVICE_USER" -type f -exec chmod g+rw {} + || exit 1
  )
}

# restart_backends_on_boot UNIT...: when any UNIT is running, the web app
# restarts its DNS and DHCP backends at its next start
# (BACKEND_RESTART_MARKER in server/src/config/defaults.js). A daemon whose
# unit changed account restarts then, once the web app runs with that
# account's group, never before: until then the old daemon and the old web
# app keep sharing the directory as before.
restart_backends_on_boot() {
  local unit data_dir="${DATA_DIR:-/var/lib/cidrella}"
  for unit in "$@"; do
    if systemctl is-active --quiet "$unit" 2>/dev/null; then
      make_data_dir "$data_dir/runtime" || return 1
      date -u +%Y-%m-%dT%H:%M:%SZ | write_data_file "$data_dir/runtime/restart-backends-on-boot"
      return
    fi
  done
}

# restrict_data_dir: the data directory 0750 (SEC-070-11), so an account
# outside group cidrella reads nothing in it. Two that are not in the group
# must still pass through it, and are let through by an ACL, search only: the
# DNS proxy (cidrella-dns, to its directory and the database) and dnsmasq's
# own user (`dnsmasq`, to dnsmasq/: a dnsmasq started before its unit showed
# it dnsmasq/ alone, a release from before 0.7.0, and a host's own dnsmasq in
# the installer's include mode). The other daemons need none: each unit shows
# them their own directory alone (TemporaryFileSystem=, BindPaths=).
#
# Search lets them open a file they know the name of, so nothing in the data
# directory is left readable by other accounts either (SEC-070-12): the web
# app writes under UMask 0027 (cidrella.service), and what an older release
# or this script made is cleared here. The two files those accounts do read
# besides their own are given to them by an ACL, a default ACL on the
# directory for what the web app writes there later: the GeoIP database to
# the proxy, dnsmasq/ to dnsmasq's user. Without setfacl, or on a filesystem
# without ACLs, the directory keeps its mode and nothing is cleared.
restrict_data_dir() {
  local data_dir="${DATA_DIR:-/var/lib/cidrella}" user
  command -v setfacl >/dev/null 2>&1 || return 0
  for user in cidrella-dns dnsmasq; do
    id "$user" >/dev/null 2>&1 || continue
    as_service_user setfacl -m "u:$user:x" -- "$data_dir" 2>/dev/null || return 0
  done
  (
    cd / || exit 1
    # Made here when missing, so the GeoIP database downloaded later takes
    # the default ACL.
    make_data_dir "$data_dir/geoip" || exit 1
    grant_data_read cidrella-dns "$data_dir/geoip" || exit 1
    if id dnsmasq >/dev/null 2>&1; then
      grant_data_read dnsmasq "$data_dir/dnsmasq" || exit 1
    fi
    as_service_user chmod 0750 "$data_dir" || exit 1
    as_service_user find "$data_dir" -user "$CIDRELLA_SERVICE_USER" ! -type l -perm /o=rwx \
      -exec chmod o-rwx {} + || exit 1
    clear_root_world_bits "$data_dir"
  )
}

# clear_root_world_bits DATA_DIR: the files root made in the data directory
# (an older updater's log and snapshot notes) lose their world bits too. A
# path there may be swapped for a link by the service user, so each one is
# walked a directory at a time without following a link (through
# /proc/self/fd, never by name again), and what was opened is changed, as
# dnsmasq-perms.sh does. perl is in perl-base, always installed.
clear_root_world_bits() {
  local data_dir="$1"
  [ "$(id -u)" -eq 0 ] || return 0
  find "$data_dir" -xdev -user root -type f -perm /o=rwx -printf '%P\0' 2>/dev/null |
    perl -MFcntl -0 -ne '
      our $root;
      chomp; my @parts = split m{/}, $_; my $name = pop @parts;
      sysopen(my $dh, $root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW) or next;
      my $ok = 1;
      for my $part (@parts) {
        sysopen(my $next, "/proc/self/fd/" . fileno($dh) . "/$part",
          O_RDONLY | O_DIRECTORY | O_NOFOLLOW) or do { $ok = 0; last };
        $dh = $next;
      }
      $ok or next;
      sysopen(my $fh, "/proc/self/fd/" . fileno($dh) . "/$name",
        O_RDONLY | O_NOFOLLOW | O_NONBLOCK) or next;
      my @st = stat($fh);
      -f _ && $st[4] == 0 or next;
      chmod($st[2] & 07770, $fh);
      BEGIN { our $root = shift @ARGV }
    ' "$data_dir" || true
}

# grant_data_read USER DIR: USER may read DIR and everything in it, and what
# is made there later (a default ACL), whatever the umask. A missing DIR is
# left alone. Runs as the service user, on what it owns.
grant_data_read() {
  local user="$1" dir="$2"
  [ -d "$dir" ] && [ ! -L "$dir" ] || return 0
  as_service_user find "$dir" -user "$CIDRELLA_SERVICE_USER" -type d \
    -exec setfacl -m "u:$user:rx" -m "d:u:$user:rX" -m "d:o::-" {} + || return 1
  as_service_user find "$dir" -user "$CIDRELLA_SERVICE_USER" -type f \
    -exec setfacl -m "u:$user:r" {} +
}

# prepare_dns_proxy_access: what the DNS proxy needs to run as its own
# account, cidrella-dns (SEC-070-06), which ensure_service_user made first.
# The web app's account joins its group, to reach its socket. The proxy's
# directory, $DATA_DIR/dns-proxy, is the web app's, group cidrella-dns,
# setgid, 2770: the proxy may write there and nowhere else in the data
# directory. The config the web app last gave it moves there from runtime/,
# so it serves from its first start. And it is given read on the database by
# an ACL, the files then 0640 (server/src/utils/proxy-db-access.js does the
# same at every boot, for the -wal and -shm SQLite makes again); without
# setfacl, or on a filesystem without ACLs, the modes are left as they are.
# Every step in the data directory runs as the service user.
prepare_dns_proxy_access() {
  local proxy_user=cidrella-dns
  local data_dir="${DATA_DIR:-/var/lib/cidrella}"
  local dir="$data_dir/dns-proxy"
  if ! id -nG "$CIDRELLA_SERVICE_USER" 2>/dev/null | tr ' ' '\n' | grep -qx "$proxy_user"; then
    usermod -aG "$proxy_user" "$CIDRELLA_SERVICE_USER" || return 1
  fi
  as_service_user mkdir -p "$dir" || return 1
  as_service_user chgrp "$proxy_user" "$dir" || return 1
  as_service_user chmod 2770 "$dir" || return 1
  if [ -f "$data_dir/runtime/dns-proxy-config.json" ] && [ ! -e "$dir/dns-proxy-config.json" ]; then
    as_service_user sh -c 'cp "$1" "$2.tmp" && chmod 0640 "$2.tmp" && mv -f "$2.tmp" "$2"' _ \
      "$data_dir/runtime/dns-proxy-config.json" "$dir/dns-proxy-config.json" || true
  fi
  command -v setfacl >/dev/null 2>&1 || return 0
  as_service_user setfacl -m "u:$proxy_user:x" -- "$data_dir" 2>/dev/null || return 0
  local file
  for file in "$data_dir/cidrella.db" "$data_dir/cidrella.db-wal" "$data_dir/cidrella.db-shm"; do
    [ -f "$file" ] && [ ! -L "$file" ] || continue
    as_service_user setfacl -m "u:$proxy_user:r" -- "$file" 2>/dev/null &&
      as_service_user chmod 0640 "$file"
  done
  return 0
}
