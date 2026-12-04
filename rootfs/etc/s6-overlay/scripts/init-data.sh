#!/bin/sh
# Initialize data directories and set ownership for cidrella user

PUID=${PUID:-65532}
PGID=${PGID:-65532}

# Apply timezone if TZ is set and tzdata is installed
if [ -n "$TZ" ] && [ -f "/usr/share/zoneinfo/$TZ" ]; then
  cp "/usr/share/zoneinfo/$TZ" /etc/localtime
  echo "$TZ" > /etc/timezone
  echo "Timezone set to $TZ"
fi

mkdir -p /data/certs
mkdir -p /data/backups
mkdir -p /data/dnsmasq/hosts.d
mkdir -p /data/dnsmasq/dhcp-hosts.d
mkdir -p /data/dnsmasq/conf.d
mkdir -p /data/blocklists
mkdir -p /data/anomaly/models
mkdir -p /data/kea /data/pdns /data/radvd /data/runtime
# A Kea, PowerDNS or radvd left enabled by the last run starts only once
# CIDRella asks again. dnsmasq's disable flag is kept: it says which stack
# serves, and dnsmasq must stay down across a restart while PowerDNS does.
rm -f /data/runtime/kea-dhcp4.enabled /data/runtime/kea-dhcp6.enabled \
  /data/runtime/pdns-auth.enabled /data/runtime/pdns-recursor.enabled \
  /data/runtime/radvd.enabled

# Copy default dnsmasq config if not present
if [ ! -f /data/dnsmasq/dnsmasq.conf ]; then
  cp /app/dnsmasq/dnsmasq.conf.default /data/dnsmasq/dnsmasq.conf
  echo "Copied default dnsmasq configuration"
fi

# Fix listen-address=0.0.0.0: dnsmasq with bind-dynamic ignores 0.0.0.0
# Replace with 127.0.0.1 + all real interface IPs
if grep -q '^listen-address=0\.0\.0\.0' /data/dnsmasq/dnsmasq.conf; then
  # Build replacement: 127.0.0.1 + each non-loopback IPv4 address
  LISTEN_LINES="listen-address=127.0.0.1"
  for addr in $(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1); do
    LISTEN_LINES="$LISTEN_LINES\nlisten-address=$addr"
  done
  sed -i "s|^listen-address=0\.0\.0\.0|${LISTEN_LINES}|" /data/dnsmasq/dnsmasq.conf
  echo "Fixed dnsmasq listen-address: replaced 0.0.0.0 with explicit IPs"
fi

# Ensure log-facility and pid-file are present
if ! grep -q '^log-facility=' /data/dnsmasq/dnsmasq.conf; then
  echo "log-facility=/data/dnsmasq/dnsmasq.log" >> /data/dnsmasq/dnsmasq.conf
  echo "Added log-facility to dnsmasq config"
fi
if ! grep -q '^pid-file=' /data/dnsmasq/dnsmasq.conf; then
  echo "pid-file=/data/dnsmasq/dnsmasq.pid" >> /data/dnsmasq/dnsmasq.conf
  echo "Added pid-file to dnsmasq config"
fi

# Remove existing cidrella user/group (from Dockerfile defaults)
deluser cidrella 2>/dev/null
delgroup cidrella 2>/dev/null

# Remove any other user/group that conflicts with requested PUID/PGID
CONFLICT_USER=$(getent passwd "$PUID" 2>/dev/null | cut -d: -f1)
if [ -n "$CONFLICT_USER" ]; then
  deluser "$CONFLICT_USER" 2>/dev/null
  echo "Removed conflicting user $CONFLICT_USER (had UID $PUID)"
fi

CONFLICT_GROUP=$(getent group "$PGID" 2>/dev/null | cut -d: -f1)
if [ -n "$CONFLICT_GROUP" ]; then
  delgroup "$CONFLICT_GROUP" 2>/dev/null
  echo "Removed conflicting group $CONFLICT_GROUP (had GID $PGID)"
fi

# Create cidrella group and user with requested PUID/PGID
addgroup -g "$PGID" cidrella
adduser -D -u "$PUID" -G cidrella -H -s /sbin/nologin cidrella

# The web app reaches the DNS proxy's socket through the proxy's group, and
# shares each DNS and DHCP daemon's directory through that daemon's group.
for group in cidrella-dns cidrella-dnsmasq cidrella-pdns cidrella-kea cidrella-radvd; do
  addgroup cidrella "$group" 2>/dev/null
done

# Set ownership on data directory
chown -R "$PUID:$PGID" /data
echo "Data directory owned by cidrella (PUID=$PUID PGID=$PGID)"

# The DNS and DHCP daemons run as accounts of their own (SEC-070-10). Each
# directory stays the web app's, with the daemon's group, setgid, and group
# read and write on what is in it: what either one makes there, the other may
# use (the run scripts' umask 0007). dnsmasq's log is made here so both can
# write it. Kea's run/ is the daemon's own (kea.sh).
mkdir -p /data/pdns /data/kea /data/radvd
touch /data/dnsmasq/dnsmasq.log
for pair in dnsmasq:cidrella-dnsmasq pdns:cidrella-pdns kea:cidrella-kea radvd:cidrella-radvd; do
  dir="/data/${pair%%:*}"
  group="${pair#*:}"
  find "$dir" -path /data/kea/run -prune -o ! -type l -exec chown "$PUID:$group" {} +
  find "$dir" -path /data/kea/run -prune -o -type d -exec chmod g+rwxs {} +
  find "$dir" -path /data/kea/run -prune -o -type f -exec chmod g+rw {} +
done
if [ -d /data/kea/run ]; then chown -R cidrella-kea:cidrella-kea /data/kea/run; fi

# The DNS proxy runs as cidrella-dns (SEC-070-06): it writes its own
# directory alone, the web app's, group cidrella-dns, setgid, and reads the
# database by an ACL, the files then 0640 (the web app grants it again at
# every boot, for the -wal and -shm SQLite makes again). A volume without
# ACLs keeps the database's mode.
mkdir -p /data/dns-proxy
if [ -f /data/runtime/dns-proxy-config.json ] && [ ! -e /data/dns-proxy/dns-proxy-config.json ]; then
  cp /data/runtime/dns-proxy-config.json /data/dns-proxy/dns-proxy-config.json
fi
chown -R "$PUID:cidrella-dns" /data/dns-proxy
chmod 2770 /data/dns-proxy
chmod 0640 /data/dns-proxy/dns-proxy-config.json 2>/dev/null
if setfacl -m u:cidrella-dns:x /data 2>/dev/null; then
  # A fresh volume has no database yet. An if, not a bare test, so the
  # script's status is not that of the last file found missing: s6 counts
  # init-data as failed then and starts nothing that depends on it.
  for db in /data/cidrella.db /data/cidrella.db-wal /data/cidrella.db-shm; do
    if [ -f "$db" ]; then
      setfacl -m u:cidrella-dns:r "$db" && chmod 0640 "$db"
    fi
  done
fi

# /data 0750 (SEC-070-11): an account outside group cidrella reads nothing in
# it. The DNS proxy and the daemons pass through it to their own directories
# by an ACL, search only. A volume without ACLs keeps its mode.
restrict=true
for user in cidrella-dns cidrella-dnsmasq cidrella-pdns cidrella-kea cidrella-radvd; do
  setfacl -m "u:$user:x" /data 2>/dev/null || restrict=false
done
if [ "$restrict" = true ]; then
  chmod 0750 /data
  # Search lets those accounts open a file they know the name of, so nothing
  # in /data stays readable by other accounts (SEC-070-12): the web app
  # writes under umask 027 (node-app), and what an older release left is
  # cleared here. The proxy reads the GeoIP database by an ACL, a default one
  # for the file the web app downloads again later.
  # Made here when missing, so the database downloaded later takes the ACL.
  if [ ! -d /data/geoip ]; then
    mkdir /data/geoip && chown "$PUID:$PGID" /data/geoip
  fi
  if [ -d /data/geoip ] && [ ! -L /data/geoip ]; then
    find /data/geoip -type d -exec setfacl -m u:cidrella-dns:rx -m d:u:cidrella-dns:rX -m d:o::- {} +
    find /data/geoip -type f -exec setfacl -m u:cidrella-dns:r {} +
  fi
  find /data -xdev ! -type l -perm /o=rwx -exec chmod o-rwx {} +
fi
exit 0
