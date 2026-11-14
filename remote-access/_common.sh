#!/usr/bin/env bash
# Shared bash helpers for the memory-desk / EasyTier remote-access scripts.
# Source this file; it defines functions and defaults only.
#
# Enforced here:
#   * `fail` prints one explicit reason and exits 1 (fail-fast contract).
#   * Network credentials are never echoed; only their length is reported.
#   * Every EasyTier invocation is validated before it is printed.
set -euo pipefail
IFS=$'\n\t'

# Official EasyTier project and release locations. Nothing is auto-downloaded.
EASYTIER_REPO="https://github.com/EasyTier/EasyTier"
EASYTIER_RELEASES="https://github.com/EasyTier/EasyTier/releases"
EASYTIER_DOCS="https://easytier.cn/guide/download.html"

log() { printf '[easytier] %s\n' "$*"; }

fail() {
  printf '[easytier] FAILED: %s\n' "${1:-unspecified failure}" >&2
  if [ -n "${2:-}" ]; then printf '[easytier] hint:   %s\n' "$2" >&2; fi
  exit 1
}

# Locate a binary by name: explicit dir wins, then PATH.
find_tool() {
  local name="$1" dir="${2:-}"
  if [ -n "$dir" ]; then
    if [ -x "$dir/$name" ]; then printf '%s\n' "$dir/$name"; return 0; fi
    return 1
  fi
  command -v "$name" 2>/dev/null || return 1
}

require_tools() {
  local dir="${1:-}"
  local core cli
  core="$(find_tool easytier-core "$dir" || true)"
  cli="$(find_tool easytier-cli "$dir" || true)"
  if [ -z "$core" ] || [ -z "$cli" ]; then
    local where="on PATH"
    [ -n "$dir" ] && where="in $dir"
    fail "EasyTier CLI incomplete $where (need easytier-core and easytier-cli)." \
         "Install from the official release assets ($EASYTIER_RELEASES), verify SHA-256, unpack, then pass --exe-dir. See $EASYTIER_DOCS"
  fi
  printf '%s\n%s\n' "$core" "$cli"
}

# Resolve a setting from an environment variable, accepting two names so the
# scripts coexist with a second naming convention. $1 = preferred name,
# $2 = fallback name. Never prints the value.
# Note: this only emits the value; callers must not echo it.
env_any() {
  local primary="$1" fallback="$2" v=""
  v="${!primary:-}"
  if [ -z "$v" ] && [ -n "$fallback" ]; then v="${!fallback:-}"; fi
  printf '%s' "$v"
}

# Read a required environment variable without printing its value.
# Accepts a fallback name (see env_any) so either naming convention works.
require_env() {
  local name="$1" hint="${2:-}" fallback="${3:-}" value
  value="$(env_any "$name" "$fallback")"
  if [ -z "${value// /}" ]; then
    fail "$name is not set (or is empty) in this shell." "$hint"
  fi
  printf '%s' "$value"
}

# EasyTier needs literal IPv4s for -i and for port-forward targets.
require_ipv4() {
  local value="$1" label="$2" o
  [[ "$value" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] \
    || fail "$label must be a literal IPv4 address (e.g. 10.144.144.1), got an invalid value."
  IFS='.' read -r -a o <<<"$value"
  for part in "${o[@]}"; do
    [ "$part" -le 255 ] || fail "$label has an octet above 255."
    [[ "$part" == "0" || "$part" != 0* ]] || fail "$label has a zero-padded octet; write it plainly."
  done
  printf '%s' "$value"
}

require_port() {
  local value="$1" label="$2"
  [[ "$value" =~ ^[0-9]{1,5}$ ]] || fail "$label must be an integer from 1 to 65535."
  [ "$value" -ge 1 ] && [ "$value" -le 65535 ] || fail "$label must be an integer from 1 to 65535."
  printf '%s' "$value"
}

# Refuse to publish the tunnel endpoint on every interface.
forbid_wildcard_listener() {
  local value="${1:-}"
  [ -n "$value" ] || return 0
  if [[ "$value" =~ ^[a-z]+://(\[::\]|0\.0\.0\.0):[0-9]+/?$ ]]; then
    fail "mapped listener $value publishes the tunnel endpoint on all interfaces." \
         'Bind the mapped listener to the specific upstream/WAN address instead; public exposure is never automatic.'
  fi
  printf '%s' "$value"
}

# True when every listener on $port is bound to a loopback address.
# Return codes: 0 loopback-only, 1 some non-loopback listener, 2 unknown/no listener.
port_is_loopback_only() {
  local port="$1" line addr host bad=0 seen=0 listing=""
  # Linux/macOS: POSIX regex in awk. Windows (Git Bash, msys): native path parse,
  # because the Windows netstat does not accept -l/-t and prints a different layout.
  if [ "$(uname -s 2>/dev/null || printf unknown)" = 'Linux' ]; then
    if listing="$(netstat -ltn 2>/dev/null)" && [ -n "$listing" ]; then
      :
    elif listing="$(ss -ltn 2>/dev/null)" && [ -n "$listing" ]; then
      :
    else
      return 2
    fi
    while IFS= read -r line; do
      addr="$(printf '%s' "$line" | awk -v p=":$port\$" '$4 ~ p {print $4}')"
      [ -n "$addr" ] || continue
      seen=1
      host="${addr%:*}"
      host="${host#[}"; host="${host%]}"
      case "$host" in
        127.0.0.1|::1|localhost) ;;
        *) bad=1 ;;
      esac
    done <<<"$listing"
  else
    if listing="$(netstat -an -p TCP 2>/dev/null)" && [ -n "$listing" ]; then
      :
    else
      return 2
    fi
    while IFS= read -r line; do
      case "$line" in
        *LISTENING*) ;;
        *) continue ;;
      esac
      # Columns: Proto | Local Address | Foreign Address | State | PID
      addr="$(printf '%s' "$line" | awk '{print $2}')"
      case "$addr" in
        *":$port") ;;
        *) continue ;;
      esac
      seen=1
      host="${addr%:*}"
      host="${host#[}"; host="${host%]}"
      case "$host" in
        127.0.0.1|::1) ;;
        *) bad=1 ;;
      esac
    done <<<"$listing"
  fi
  [ "$seen" -eq 1 ] || return 2
  [ "$bad" -eq 0 ] && return 0
  return 1
}

# Print a command line with secrets replaced by a placeholder.
redact_cmd() {
  printf '%s ' "easytier-core" "[REDACTED-INVOCATION]"
}
