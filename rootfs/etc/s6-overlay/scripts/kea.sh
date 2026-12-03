#!/bin/sh
# Run one Kea daemon (kea.sh 4 or kea.sh 6) once CIDRella wants it. Kea runs
# only while it is the DHCP server: until then this waits for the enable file
# CIDRella writes (backends/kea/paths.js enableFlagPath) and removes on stop.
# The paths and KEA_* variables must agree with backends/kea/paths.js.
FAMILY="$1"
# Group cidrella may control this service (s6-svc), while it waits too: the
# web app reloads, restarts and stops it that way, since it cannot signal
# another account.
s6-svperms -O cidrella .
FLAG="/data/runtime/kea-dhcp${FAMILY}.enabled"
while [ ! -f "$FLAG" ]; do
  sleep 1
done

# Kea runs as cidrella-kea, outside group cidrella (SEC-070-10), in the web
# app's directory with its group (init-data.sh). It wants its control-socket
# directory 0750 or stricter: that one is its own. umask 0007: the leases and
# logs it makes, the web app may read and remove.
install -d -m 0750 -o cidrella-kea -g cidrella-kea /data/kea/run
install -d -m 2770 -o cidrella -g cidrella-kea /data/kea/log
umask 0007

export KEA_DHCP_DATA_DIR=/data/kea
export KEA_LOG_FILE_DIR=/data/kea/log
export KEA_LEGAL_LOG_DIR=/data/kea/log
export KEA_CONTROL_SOCKET_DIR=/data/kea/run
export KEA_PIDFILE_DIR=/data/kea/run
export KEA_LOCKFILE_DIR=/data/kea/run
exec s6-setuidgid cidrella-kea "kea-dhcp${FAMILY}" -c "/data/kea/kea-dhcp${FAMILY}.conf"
