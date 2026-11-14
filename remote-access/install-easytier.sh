#!/usr/bin/env bash
# Detect (and verify) an EasyTier CLI installation. Never installs anything.
#
# Checks that easytier-core and easytier-cli run, prints their versions, and
# prints the official download location plus the integrity checks the operator
# must perform by hand. Fails with one explicit reason (exit 1) when unusable.
#
# This script does NOT download, unpack, or install EasyTier: running an
# unverified binary from a mirror is an unreviewed code-execution path.
#
# Usage:
#   bash remote-access/install-easytier.sh [--exe-dir DIR]
#
# Options:
#   --exe-dir DIR   Folder holding the unpacked EasyTier binaries (default: PATH)
#   -h, --help      Show this help
set -euo pipefail
IFS=$'\n\t'

EXE_DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --exe-dir) [ $# -ge 2 ] || { printf 'missing value for --exe-dir\n' >&2; exit 1; }; EXE_DIR="$2"; shift 2 ;;
    --exe-dir=*) EXE_DIR="${1#*=}"; shift ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'unknown argument: %s (use --help)\n' "$1" >&2; exit 1 ;;
  esac
done

log() { printf '[easytier] %s\n' "$*"; }
fail() {
  printf '[easytier] FAILED: %s\n' "$1" >&2
  if [ -n "${2:-}" ]; then printf '[easytier] hint:   %s\n' "$2" >&2; fi
  exit 1
}

# Locate a binary by name: --exe-dir wins, then PATH.
find_tool() {
  local name="$1"
  if [ -n "$EXE_DIR" ]; then
    if [ -x "$EXE_DIR/$name" ]; then printf '%s\n' "$EXE_DIR/$name"; return 0; fi
    return 1
  fi
  command -v "$name" 2>/dev/null || return 1
}

show_download_instructions() {
  local why="$1"
  printf '\n  %s\n\n' "$why"
  cat <<'TXT'
  Official download pages:
    * Release assets : https://github.com/EasyTier/EasyTier/releases
    * Download index : https://easytier.cn/guide/download.html
    * CLI install doc: https://easytier.cn/guide/installation.html

  Steps (do these yourself; this script performs none of them):
    1. Download the Linux CLI archive for this architecture, e.g.
         easytier-linux-x86_64-v<version>.zip
       from the official GitHub release page only.
    2. Verify integrity BEFORE running anything:
         - prefer a release that publishes a SHA-256 or signature;
         - otherwise compare against the digest published with that release;
         - refuse the file if no official digest is published for it.
       Linux:  sha256sum easytier-linux-x86_64-v<version>.zip
    3. Unpack into a folder you control, e.g. ~/tools/easytier/ .
       The archive contains easytier-core, easytier-cli, easytier-web and
       easytier-web-embed. Only core+cli are needed here.
    4. Make them executable and re-run this check:
         cd <unpacked-dir> && chmod +x easytier-core easytier-cli
         bash remote-access/install-easytier.sh --exe-dir "$PWD"

  Do not use unofficial "one-click" mirrors, and do not run an archive whose
  digest you have not checked. The upstream one-line installer script also
  needs sudo and systemd; it is intentionally not called from here.
TXT
}

log 'memory-desk remote access: EasyTier installation check (read-only)'

CORE="$(find_tool easytier-core || true)"
CLI="$(find_tool easytier-cli || true)"

if [ -z "$CORE" ] || [ -z "$CLI" ]; then
  missing=""
  [ -z "$CORE" ] && missing="easytier-core"
  [ -z "$CLI" ] && missing="${missing:+$missing, }easytier-cli"
  where="on PATH"
  [ -n "$EXE_DIR" ] && where="in $EXE_DIR"
  show_download_instructions "Missing $missing $where."
  fail "EasyTier CLI not installed: $missing" \
       'Print/download steps are above; unpack from the official release and re-run with --exe-dir.'
fi

log "easytier-core : $CORE"
log "easytier-cli  : $CLI"

# Version probes prove the binaries actually execute on this machine.
if ! core_out="$("$CORE" --version 2>&1)"; then
  fail "easytier-core at $CORE did not run." \
       'Possibly wrong CPU architecture or a truncated download; re-download and re-verify the SHA-256.'
fi
if ! cli_out="$("$CLI" --version 2>&1)"; then
  fail "easytier-cli at $CLI did not run." 'Re-download the official archive and re-verify its SHA-256.'
fi
log "version (core): $(printf '%s' "$core_out" | tr '\n' ' ')"
log "version (cli) : $(printf '%s' "$cli_out" | tr '\n' ' ')"

log 'Checking whether an EasyTier instance is already running (local RPC portal)...'
if "$CLI" peer >/dev/null 2>&1; then
  log 'An EasyTier instance is reachable; the core is already running.'
else
  cat <<'TXT'

  Note: no running EasyTier instance answered easytier-cli.
  That is expected before you start one. After starting the host or client
  script, "easytier-cli peer" / "route" / "node" must succeed.
TXT
fi

printf '\n'
log 'OK: EasyTier CLI present, executable, and reported a version.'
log 'Next: run start-host-easytier.sh on the host, or join-client-easytier.sh on the remote machine.'
