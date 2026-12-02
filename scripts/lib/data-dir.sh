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
write_data_file() {
  as_service_user sh -c 'tmp="$1.$$.tmp"; cat > "$tmp" && mv -f "$tmp" "$1"' _ "$1"
}

# append_data_file FILE: stdin is added to the end of FILE.
append_data_file() {
  as_service_user sh -c 'exec cat >> "$1"' _ "$1"
}

# make_data_dir DIR: DIR under the data directory, made by the service user
# with mode 0750 when it is new. Never `install -d -o` as root: it follows a
# link at DIR and hands the target to the service user.
make_data_dir() {
  as_service_user mkdir -p -m 0750 "$1"
}
