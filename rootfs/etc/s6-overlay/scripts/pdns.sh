#!/bin/sh
# Run one PowerDNS daemon (pdns.sh auth or pdns.sh recursor) once CIDRella
# wants it. PowerDNS runs only while it is the DNS server: until then this
# waits for the enable file CIDRella writes (backends/pdns/paths.js
# enableFlagPath) and removes on stop. The paths must agree with
# backends/pdns/paths.js; CIDRella renders both config dirs.
DAEMON="$1"
# Group cidrella may control this service (s6-svc), while it waits too: the
# web app reloads, restarts and stops it that way, since it cannot signal
# another account.
s6-svperms -O cidrella .
FLAG="/data/runtime/pdns-${DAEMON}.enabled"
while [ ! -f "$FLAG" ]; do
  sleep 1
done

# Both daemons run as cidrella-pdns, outside group cidrella (SEC-070-10), in
# the web app's directory with their group (init-data.sh). umask 0007: what
# they make, the web app may read and write.
install -d -m 2770 -o cidrella -g cidrella-pdns /data/pdns/run
umask 0007

# Output goes to pdns.log, the DNS log CIDRella shows on this stack; CIDRella
# writes its query lines into the same file, so both can.
LOG=/data/pdns/pdns.log
if [ ! -e "$LOG" ]; then
  : >"$LOG"
  chown cidrella:cidrella-pdns "$LOG"
  chmod 0660 "$LOG"
fi

if [ "$DAEMON" = "auth" ]; then
  exec s6-setuidgid cidrella-pdns pdns_server --config-dir=/data/pdns/auth \
    --guardian=no --daemon=no --disable-syslog --write-pid=no >>"$LOG" 2>&1
fi
exec s6-setuidgid cidrella-pdns pdns_recursor --config-dir=/data/pdns/recursor \
  --daemon=no --disable-syslog --write-pid=no >>"$LOG" 2>&1
