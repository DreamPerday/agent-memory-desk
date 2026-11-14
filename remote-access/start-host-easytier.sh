#!/usr/bin/env bash
# Start EasyTier on the memory-desk HOST machine and expose the loopback MCP
# port on the overlay network only. Linux (and other POSIX hosts) only.
#
# On Windows use start-host-easytier.ps1 instead: TUN creation, elevation, and
# listener inspection all follow the Windows model there, and EasyTier's
# Windows builds are .exe files this script would not find.
#
# Host half of the topology in docs/easytier.md. It:
#   1. reads the EasyTier network name/secret from the environment (or prompts
#      with hidden input) and never writes, echoes, or logs them;
#   2. proves the MCP server is bound to LOOPBACK ONLY on the chosen port and
#      that data/mcp-token exists and is non-empty;
#   3. starts easytier-core with an explicit overlay IPv4, RPC portal pinned to
#      loopback, private mode, and no wildcard port-forward;
#   4. prints the exact easytier-cli commands to verify the result.
#
# It never: listens on 0.0.0.0 for the app/panel/forward; passes the app port
# through EasyTier --port-forward (that binds a HOST address and targets an
# OVERLAY address -- the opposite direction); or starts/stops memory-desk.
#
# Linux needs root (or CAP_NET_ADMIN) to create the TUN device.
#
# Usage:
#   sudo --preserve-env=EASYTIER_NETWORK_NAME,EASYTIER_NETWORK_SECRET,EASYTIER_PEERS \
#     bash remote-access/start-host-easytier.sh --overlay-ipv4 10.144.144.1 --mcp-port 8770
#
# Options:
#   --network-name NAME     defaults to $EASYTIER_NETWORK_NAME
#   --overlay-ipv4 ADDR     this host's overlay IPv4 (literal, e.g. 10.144.144.1)
#                           defaults to $EASYTIER_HOST_OVERLAY_IPV4
#   --mcp-port PORT         memory-desk MCP port, must be loopback-only (default 8770)
#   --peers LIST            comma-separated peer URLs, defaults to $EASYTIER_PEERS
#   --exe-dir DIR           folder with easytier-core / easytier-cli (default PATH)
#   --mapped-listener URL   manual public listener address; wildcard refused
#   --dry-run               validate and print the redacted plan, start nothing
#   -h, --help              show this help
set -euo pipefail
IFS=$'\n\t'

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
# shellcheck source=_common.sh
. "$SCRIPT_DIR/_common.sh"

case "$(uname -s 2>/dev/null || printf unknown)" in
  Linux|FreeBSD|Darwin) ;;
  *)
    fail "This bash host script targets Linux/POSIX hosts; detected: $(uname -s 2>/dev/null || echo unknown)." \
         'On Windows use start-host-easytier.ps1 (elevated PowerShell) instead. It handles the TUN adapter, elevation, and listener inspection for Windows.'
    ;;
esac

NETWORK_NAME="$(env_any EASYTIER_NETWORK_NAME ET_NETWORK_NAME)"
OVERLAY_IPV4="$(env_any EASYTIER_HOST_OVERLAY_IPV4 ET_HOST_OVERLAY_IPV4)"
MCP_PORT="$(env_any ET_MCP_PORT EASYTIER_MCP_PORT)"
: "${MCP_PORT:=8770}"
PEERS="$(env_any EASYTIER_PEERS ET_PEERS)"
EXE_DIR=""
MAPPED_LISTENER=""
DRY_RUN=0

while [ $# -gt 0 ]; do
  case "$1" in
    --network-name) NETWORK_NAME="${2:?missing value for --network-name}"; shift 2 ;;
    --overlay-ipv4) OVERLAY_IPV4="${2:?missing value for --overlay-ipv4}"; shift 2 ;;
    --mcp-port) MCP_PORT="${2:?missing value for --mcp-port}"; shift 2 ;;
    --peers) PEERS="${2:?missing value for --peers}"; shift 2 ;;
    --exe-dir) EXE_DIR="${2:?missing value for --exe-dir}"; shift 2 ;;
    --mapped-listener) MAPPED_LISTENER="${2:?missing value for --mapped-listener}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) fail "unknown argument: $1 (use --help)" ;;
  esac
done

log 'memory-desk remote access: HOST side EasyTier startup'

# ---------------------------------------------------------------- 1. inputs
[ -n "$NETWORK_NAME" ] || fail 'EASYTIER_NETWORK_NAME (or ET_NETWORK_NAME) is not set and --network-name was not given.' \
  'Export it in this shell only, never in a committed file: export ET_NETWORK_NAME=<your network name>'
[[ "$NETWORK_NAME" =~ ^[A-Za-z0-9._-]{3,63}$ ]] || fail \
  'The EasyTier network name must be 3-63 characters of A-Z a-z 0-9 . _ -' \
  'A distinctive name avoids clashes with other EasyTier users; the secret is what actually authenticates.'

# Accept either naming convention; the value is never echoed.
NETWORK_SECRET="$(env_any EASYTIER_NETWORK_SECRET ET_NETWORK_SECRET)"
if [ -z "$NETWORK_SECRET" ]; then
  if [ -t 0 ]; then
    # -s: no echo. The value stays in memory only.
    read -r -s -p 'EasyTier network secret (hidden input, never stored): ' NETWORK_SECRET
    printf '\n' >&2
  fi
fi
[ -n "$NETWORK_SECRET" ] || fail 'No network secret supplied.' \
  'Export EASYTIER_NETWORK_SECRET (e.g. from your password manager) or answer the prompt.'
[ "${#NETWORK_SECRET}" -ge 16 ] || fail \
  "The EasyTier network secret is only ${#NETWORK_SECRET} characters." \
  'Use a generated secret of at least 16 (ideally 32+) characters; it is the only shared credential protecting the overlay.'
log "Network secret: supplied, ${#NETWORK_SECRET} characters (value never printed)"

[ -n "$OVERLAY_IPV4" ] || fail 'EASYTIER_HOST_OVERLAY_IPV4 is not set and --overlay-ipv4 was not given.' \
  'Pick a literal address inside the overlay subnet your peers use, e.g. 10.144.144.1'
OVERLAY_IPV4="$(require_ipv4 "$OVERLAY_IPV4" '--overlay-ipv4')"
case "$OVERLAY_IPV4" in
  127.*) fail 'The overlay IPv4 must not be a loopback address.' 'Use an address in the overlay range, e.g. 10.144.144.1' ;;
esac
MCP_PORT="$(require_port "$MCP_PORT" '--mcp-port')"

[ -n "$PEERS" ] || fail 'No peers are configured (EASYTIER_PEERS / --peers).' \
  'Give at least one shared-node or static peer URL, e.g. tcp://203.0.113.10:11010.'
PEER_ARGS=()
IFS=',' read -r -a raw_peers <<<"$PEERS"
for p in "${raw_peers[@]}"; do
  p="${p#"${p%%[![:space:]]*}"}"; p="${p%"${p##*[![:space:]]}"}"
  [ -n "$p" ] || continue
  [[ "$p" =~ ^(tcp|udp|ws|wss|wg|quic|faketcp)://[^[:space:]/]+$ ]] || fail \
    "Peer \"$p\" is not a valid EasyTier peer URL." \
    'Expected protocol://host:port such as tcp://203.0.113.10:11010'
  PEER_ARGS+=("--peers" "$p")
done
[ "${#PEER_ARGS[@]}" -gt 0 ] || fail 'EASYTIER_PEERS contained no usable entries.'
MAPPED_LISTENER="$(forbid_wildcard_listener "$MAPPED_LISTENER")"

# ------------------------------------------------------- 2. tooling
tools_out="$(require_tools "$EXE_DIR")"
CORE_BIN="$(printf '%s\n' "$tools_out" | sed -n '1p')"
CLI_BIN="$(printf '%s\n' "$tools_out" | sed -n '2p')"
log "easytier-core: $CORE_BIN"

# ---------------------------------------- 3. the app must be up + loopback-only
# Checked before the token file on purpose: whether the MCP server creates its
# own token on first run or expects one to exist, a running listener is the
# precondition either way, and its absence is the clearer failure to report.
log "Checking that port $MCP_PORT is listening on loopback only..."
set +e
port_is_loopback_only "$MCP_PORT"
listener_state=$?
set -e
case "$listener_state" in
  2) fail "Nothing is listening on TCP $MCP_PORT (or the listener could not be inspected)." \
       "Start the memory-desk MCP server first (it binds 127.0.0.1:$MCP_PORT and normally creates data/mcp-token on first run). The overlay must never be opened before the service it fronts." ;;
  1) fail "TCP $MCP_PORT has a non-loopback listener." \
       'The MCP server contract is loopback-only. Exposing an app that already listens on 0.0.0.0 would publish it to every network this host joins. Fix the bind address first.' ;;
esac
log "OK: $MCP_PORT is loopback-only"

# ------------------------------------------------------------- 4. token file
# Contract verified against mcp-server.mjs: ensureMcpToken() CREATES
# data/mcp-token on its first HTTP run as 32 random bytes hex (exactly 64
# lowercase hex chars, mode 0600), and REFUSES TO START if an existing file
# holds anything else. So the token is never generated here; only its shape is
# checked, and the value is never read into a printable variable.
APP_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"
TOKEN_PATH="$APP_ROOT/data/mcp-token"
[ -f "$TOKEN_PATH" ] || fail "Bearer token file not found: $TOKEN_PATH" \
  'mcp-server.mjs creates it on its first HTTP run. Start the MCP server once (node mcp-server.mjs --http <port>), then re-run this script. This script never creates or prints tokens.'
TOKEN_TRIMMED="$(tr -d '[:space:]' <"$TOKEN_PATH")"
TOKEN_LEN="$(( ${#TOKEN_TRIMMED} ))"
token_ok=0
[ "$TOKEN_LEN" -eq 64 ] && printf '%s' "$TOKEN_TRIMMED" | grep -qE '^[a-f0-9]{64}$' && token_ok=1
unset TOKEN_TRIMMED
[ "$token_ok" -eq 1 ] || fail \
  "data/mcp-token is not exactly 64 lowercase hex characters ($TOKEN_LEN chars seen)." \
  'mcp-server.mjs only accepts 32 random bytes as hex. Delete an invalid file and let the server recreate it. The value was not printed.'
log "Bearer token file present and well-formed (64 hex chars, not printed): $TOKEN_PATH"

# ------------------------------------------------------- 4. build the plan
HOST_LABEL="md-host-$(hostname 2>/dev/null | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9-' | cut -c1-40)"
[ -n "$HOST_LABEL" ] || HOST_LABEL="md-host"

# The RPC portal is pinned to loopback so the management API is never exposed.
RPC_PORTAL="127.0.0.1:15888"
CORE_ARGS=(
  --network-name "$NETWORK_NAME"
  --network-secret "$NETWORK_SECRET"
  --hostname "$HOST_LABEL"
  --ipv4 "$OVERLAY_IPV4"
  --rpc-portal "$RPC_PORTAL"
  --private-mode true
  --tcp-whitelist "$MCP_PORT"
  --file-log-level info
)
CORE_ARGS+=("${PEER_ARGS[@]}")
[ -n "$MAPPED_LISTENER" ] && CORE_ARGS+=(--mapped-listeners "$MAPPED_LISTENER")

SAFE_PLAN="easytier-core --network-name $NETWORK_NAME --network-secret [REDACTED] --hostname $HOST_LABEL \
--ipv4 $OVERLAY_IPV4 --rpc-portal $RPC_PORTAL --private-mode true --tcp-whitelist $MCP_PORT \
--file-log-level info ${PEER_ARGS[*]}"
[ -n "$MAPPED_LISTENER" ] && SAFE_PLAN="$SAFE_PLAN --mapped-listeners $MAPPED_LISTENER"

printf '\n'
log 'Plan (secret redacted):'
printf '  %s\n\n' "$SAFE_PLAN"
cat <<TXT
  Notes on these flags:
  * --ipv4 $OVERLAY_IPV4 creates the TUN device; that is what makes
    $MCP_PORT reachable at $OVERLAY_IPV4:$MCP_PORT from other nodes.
  * --rpc-portal is pinned to $RPC_PORTAL so the management RPC API is
    never exposed on the overlay or on LAN interfaces.
  * --private-mode true stops this node relaying for other networks.
  * --tcp-whitelist $MCP_PORT narrows forwarded TCP to the MCP port; see
    docs/easytier.md for the full ACL (recommended over the whitelist).
  * The app port is NOT passed to --port-forward: that option binds a host
    address and forwards to an overlay address (the opposite direction).

TXT

if [ "$DRY_RUN" -eq 1 ]; then
  log 'Dry run: validation passed, nothing was started.'
  printf '\n  Re-run without --dry-run, then verify with:\n'
  printf '    %s peer\n    %s route\n    %s node   # confirms Virtual IP = %s\n' \
    "$CLI_BIN" "$CLI_BIN" "$CLI_BIN" "$OVERLAY_IPV4"
  exit 0
fi

# -------------------------------------------------------------- 5. run it
if [ "$(id -u)" -ne 0 ]; then
  log 'Not running as root; a TUN device cannot be created.'
  fail 'Root (or CAP_NET_ADMIN) is required to create the TUN device.' \
       'Re-run with sudo, preserving only the variables you need: sudo --preserve-env=EASYTIER_NETWORK_NAME,EASYTIER_NETWORK_SECRET,EASYTIER_PEERS bash remote-access/start-host-easytier.sh ... Do not switch to --no-tun: that mode cannot give this host a virtual IPv4, so peers cannot reach the MCP port.'
fi

log 'Starting easytier-core (foreground). Press Ctrl+C to stop.'
log "Verify from another terminal: $CLI_BIN peer"
printf '\n'
"$CORE_BIN" "${CORE_ARGS[@]}" || fail 'easytier-core exited non-zero.' \
  'Common causes: TUN creation blocked, UDP blocked by firewall, a wrong network name or secret (peers never join), or the RPC portal port already in use. The log lines above never contain the secret.'
log 'easytier-core exited normally.'
