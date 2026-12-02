#!/bin/bash
# CIDRella dnsmasq runtime-file permission repair.
#
# Source this file; do not execute it. Provides:
#   - repair_dnsmasq_log_permissions <data-dir>
#
# dnsmasq writes its log after dropping to the `nobody` user. CIDRella tails
# that same log for Settings > Logging, passive liveness, and metrics. Keep
# the file owned by dnsmasq's runtime user, but readable by the cidrella group.

if [ "${__CIDRELLA_DNSMASQ_PERMS_LIB_LOADED:-}" = "1" ]; then
  return 0 2>/dev/null || exit 0
fi
__CIDRELLA_DNSMASQ_PERMS_LIB_LOADED=1

repair_dnsmasq_log_permissions() {
  local data_dir="${1:-/var/lib/cidrella}"
  local log_file="$data_dir/dnsmasq/dnsmasq.log"

  # Repair, never create: cidrella-dnsmasq.service makes the log when it
  # starts, and install.sh makes it before calling this. On a host whose
  # stack is PowerDNS + Kea there is no log, and an empty one made here is
  # deleted again by the web app's next start.
  [ -f "$log_file" ] || return 0
  # The log is dnsmasq's, so this runs as root, and the directory it is in is
  # the service user's, who could put a link in its place: chgrp and chmod
  # would follow it to any file (SEC-070-03). Open it without following a
  # link and change what was opened. perl is in perl-base, always installed.
  perl -MFcntl -e '
    sysopen(my $fh, $ARGV[0], O_RDONLY | O_NOFOLLOW | O_NONBLOCK) or exit 0;
    -f $fh or exit 0;
    my $gid = getgrnam("cidrella");
    chown(-1, $gid, $fh) if defined $gid;
    chmod(0640, $fh);
  ' "$log_file" 2>/dev/null || true
}
