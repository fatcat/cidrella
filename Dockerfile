FROM node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS client-build

ARG DEV_TRACKING=0

WORKDIR /build/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
# The client imports the helpers it shares with the server (@shared/* ->
# server/src/utils), so they have to be here for the build.
COPY server/src/ /build/server/src/
RUN VITE_TRACKING=$DEV_TRACKING npx vite build

FROM node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5

# s6-overlay version
ARG S6_OVERLAY_VERSION=3.2.3.2
ARG TARGETARCH

# Install s6-overlay (noarch + arch-specific)
ADD https://github.com/just-containers/s6-overlay/releases/download/v${S6_OVERLAY_VERSION}/s6-overlay-noarch.tar.xz /tmp/s6-overlay-noarch.tar.xz
RUN S6_ARCH=$(case "$TARGETARCH" in arm64) echo "aarch64";; arm) echo "armhf";; *) echo "x86_64";; esac) && \
    wget -q -O /tmp/s6-overlay-arch.tar.xz \
      "https://github.com/just-containers/s6-overlay/releases/download/v${S6_OVERLAY_VERSION}/s6-overlay-${S6_ARCH}.tar.xz" && \
    tar -C / -Jxpf /tmp/s6-overlay-noarch.tar.xz && \
    tar -C / -Jxpf /tmp/s6-overlay-arch.tar.xz && \
    rm /tmp/s6-overlay-noarch.tar.xz /tmp/s6-overlay-arch.tar.xz

# Install system dependencies
RUN apk add --no-cache \
    dnsmasq \
    dnsmasq-utils \
    openssl \
    iputils \
    bind-tools \
    tzdata \
    logrotate \
    libcap && \
    command -v dhcp_release

# arping is iputils' (Alpine's separate arping package now conflicts with
# iputils over the command). The privileged helper runs it (below), as an
# account with no capabilities of its own, so the binary carries CAP_NET_RAW;
# compose's cap_add grants it.

# Kea, the other DHCP server. It stays down until CIDRella serves DHCP from
# it (rootfs/etc/s6-overlay/scripts/kea.sh). It runs as cidrella, so the
# binaries carry the capabilities to bind ports 67 and 547 and answer on raw
# sockets; compose already grants both (cap_add), and a file capability the
# container lacks would make the binary refuse to run. Hooks are loaded by
# bare name from Kea's hooks dir.
RUN apk add --no-cache \
    kea-dhcp4 \
    kea-dhcp6 \
    kea-hook-lease-cmds \
    kea-hook-stat-cmds \
    kea-hook-legal-log \
    kea-hook-ping-check && \
    setcap cap_net_raw,cap_net_bind_service+ep /usr/sbin/kea-dhcp4 && \
    setcap cap_net_raw,cap_net_bind_service+ep /usr/sbin/kea-dhcp6

# PowerDNS Authoritative and Recursor, the other DNS server. They stay down
# until CIDRella serves DNS from them (rootfs/etc/s6-overlay/scripts/pdns.sh)
# and run as cidrella. Recursor binds port 53 in proxy bypass mode, so it
# carries that capability; Authoritative keeps to loopback ports above 1024.
# pdns-doc holds the gsqlite3 schema CIDRella creates the database from.
RUN apk add --no-cache \
    pdns \
    pdns-backend-sqlite3 \
    pdns-doc \
    pdns-recursor && \
    test -f /usr/share/doc/pdns/schema.sqlite3.sql && \
    setcap cap_net_bind_service+ep /usr/sbin/pdns_recursor

# radvd sends the IPv6 Router Advertisements while the PowerDNS + Kea stack
# serves (dnsmasq sends its own). It stays down until then
# (rootfs/etc/s6-overlay/s6-rc.d/radvd/run) and runs as cidrella, so the
# binary carries the raw-socket capability its ICMPv6 socket needs.
RUN apk add --no-cache radvd && \
    setcap cap_net_raw+ep /usr/sbin/radvd

# Create non-root user for Node.js
RUN addgroup -g 65532 cidrella && \
    adduser -D -u 65532 -G cidrella -H -s /sbin/nologin cidrella

# The DNS proxy's account (rootfs/etc/s6-overlay/s6-rc.d/dns-proxy): it
# parses packets from the network, so it reads the database by an ACL and
# writes /data/dns-proxy alone (SEC-070-06). The web app joins its group at
# start (init-data.sh), to reach its socket. setfacl is acl's.
RUN apk add --no-cache acl && \
    addgroup -g 65530 cidrella-dns && \
    adduser -D -u 65530 -G cidrella-dns -H -s /sbin/nologin cidrella-dns

# The privileged helper's account (rootfs/etc/s6-overlay/s6-rc.d/helper). It
# alone may run arping and ping, so the web app and the DNS proxy send no raw
# packets. The capability goes on last: chown clears
# it. A busybox ping would take the whole multi-call binary with it, so the
# build stops instead.
RUN addgroup -g 65531 cidrella-helper && \
    adduser -D -u 65531 -G cidrella-helper -H -s /sbin/nologin cidrella-helper && \
    for tool in arping ping; do \
      bin=$(readlink -f "$(command -v "$tool")") && \
      case "$bin" in *busybox*) echo "$tool is busybox: $bin" >&2; exit 1 ;; esac && \
      chown root:cidrella-helper "$bin" && chmod 0750 "$bin" || exit 1; \
    done && \
    setcap cap_net_raw+ep "$(readlink -f "$(command -v arping)")"

# The DNS and DHCP daemons' accounts (SEC-070-10): they parse packets from
# the network, so they run outside group cidrella, which may reach the
# privileged helper's socket. Each writes its own directory under /data, the
# web app's with the daemon's group, setgid; the web app joins each group at
# start (init-data.sh). Both PowerDNS daemons share one. The web app has s6
# signal them (s6-svc): each run script lets group cidrella control its
# service (s6-svperms).
RUN for acct in cidrella-dnsmasq:65526 cidrella-pdns:65527 cidrella-kea:65528 cidrella-radvd:65529; do \
      addgroup -g "${acct#*:}" "${acct%%:*}" && \
      adduser -D -u "${acct#*:}" -G "${acct%%:*}" -H -s /sbin/nologin "${acct%%:*}" || exit 1; \
    done

# Set up app directory
WORKDIR /app

# Install server dependencies and Python ML dependencies for anomaly detection sidecar
COPY server/package.json server/package-lock.json ./server/
RUN apk add --no-cache python3 py3-pip py3-scikit-learn py3-numpy py3-joblib && \
    apk add --no-cache --virtual .build-deps py3-setuptools make g++ && \
    cd server && npm ci --omit=dev && cd .. && \
    apk del .build-deps && \
    setcap cap_net_bind_service+ep $(readlink -f $(which node))

# Copy application code
COPY package.json LICENSE NOTICE ./
COPY server/ ./server/
COPY dnsmasq/ ./dnsmasq/

# Copy built client
COPY --from=client-build /build/client/dist ./client/dist/

# Copy s6-overlay service definitions
COPY rootfs/ /

# The log rotation native installs get, with the container's paths; the
# logrotate service (rootfs/etc/s6-overlay/s6-rc.d/logrotate) runs it.
COPY scripts/logrotate/ /tmp/logrotate/
RUN for conf in /tmp/logrotate/*; do \
      sed 's|/var/lib/cidrella/|/data/|g' "$conf" > "/etc/logrotate.d/$(basename "$conf")"; \
    done && \
    rm -r /tmp/logrotate

# Make scripts executable
RUN chmod +x /etc/s6-overlay/scripts/*.sh && \
    chmod +x /etc/s6-overlay/s6-rc.d/*/run 2>/dev/null || true

# Environment
ENV DATA_DIR=/data
ENV HTTPS_PORT=8443
ENV HTTP_PORT=8080
ENV S6_KEEP_ENV=1
ENV PATH="/command:${PATH}"

# Expose ports
EXPOSE 8443 8080 53/udp 53/tcp 67/udp 547/udp

ENTRYPOINT ["/init"]
