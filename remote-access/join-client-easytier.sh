#!/usr/bin/env bash
# Join a remote machine to the memory-desk EasyTier overlay and register the
# read-only memory-desk MCP server with Codex, Claude Code, or DSH.
#
# Client half of the topology in docs/easytier.md. It:
#   1. verifies EasyTier is installed and the overlay answers (easytier-cli peer)
#      before touching any MCP client configuration;
#   2. proves the host's MCP endpoint rejects a request with no Bearer token,
#      i.e. that authentication is actually enforced;
#   3. prints every registration command (the token never appears in any of them);
#   4. only with --apply, runs the registration, reading the token from
#      $MEMORY_DESK_MCP_TOKEN at that moment.
#
# The token is never written to a file, never placed on a command line, and
# never passed as an argument -- clients read it from the environment.
#
# Prerequisite: this machine is already on the overlay. Start the host with
# start-host-easytier.ps1/.sh, then start EasyTier here with the SAME network
# name, secret, and peers, and confirm easytier-cli peer lists the host.
#
# Usage:
#   export MEMORY_DESK_MCP_TOKEN='<token>'      # from your password manager
#   bash remote-access/join-client-easytier.sh --host-overlay-ip 10.144.144.1 --apply
#
# Options:
#   --host-overlay-ip ADDR  HOST's overlay IPv4 as seen here (required)
#   --host-mcp-port PORT    host MCP port (default 8437)
#   --client NAME           codex | claude | dsh | all (default all)
#   --dsh-profile NAME      DSH profile to print/update (default web)
#   --dsh-config FILE       patch file for --apply on dsh
#   --exe-dir DIR           folder with easytier-core / easytier-cli
#   --apply                 actually register (default: rehearse only)
#   -h, --help              show this help
set -euo pipefail
IFS=$'\n\t'

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
# shellcheck source=_common.sh
. "$SCRIPT_DIR/_common.sh"

HOST_IP="${EASYTIER_HOST_OVERLAY_IPV4:-}"
HOST_PORT="8437"
CLIENT="all"
DSH_PROFILE="web"
DSH_CONFIG=""
EXE_DIR=""
APPLY=0

while [ $# -gt 0 ]; do
  case "$1" in
    --host-overlay-ip) HOST_IP="${2:?missing value for --host-overlay-ip}"; shift 2 ;;
    --host-mcp-port) HOST_PORT="${2:?missing value for --host-mcp-port}"; shift 2 ;;
    --client) CLIENT="${2:?missing value for --client}"; shift 2 ;;
    --dsh-profile) DSH_PROFILE="${2:?missing value for --dsh-profile}"; shift 2 ;;
    --dsh-config) DSH_CONFIG="${2:?missing value for --dsh-config}"; shift 2 ;;
    --exe-dir) EXE_DIR="${2:?missing value for --exe-dir}"; shift 2 ;;
    --apply) APPLY=1; shift ;;
    -h|--help) sed -n '2,32p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) fail "unknown argument: $1 (use --help)" ;;
  esac
done

log 'memory-desk remote access: CLIENT side overlay + MCP registration'
case "$CLIENT" in
  codex|claude|dsh) CLIENT_LIST=("$CLIENT") ;;
  all) CLIENT_LIST=(codex claude dsh) ;;
  *) fail "unknown client: $CLIENT" 'Use codex, claude, dsh, or all.' ;;
esac

# ------------------------------------------------------------ 1. EasyTier up?
tools_out="$(require_tools "$EXE_DIR")"
CORE_BIN="$(printf '%s\n' "$tools_out" | sed -n '1p')"
CLI_BIN="$(printf '%s\n' "$tools_out" | sed -n '2p')"
log "easytier-cli: $CLI_BIN"

peer_out=""
if ! peer_out="$("$CLI_BIN" peer 2>&1)"; then
  fail 'Local EasyTier is not running (easytier-cli peer failed).' \
       'Start EasyTier here with the same network name/secret/peers as the host, then re-run. Do not register an MCP endpoint on an overlay that is not up.'
fi
peer_rows="$(printf '%s\n' "$peer_out" | grep -c '|' || true)"
{ [ -n "$peer_out" ] && [ "${peer_rows:-0}" -gt 0 ]; } || fail 'easytier-cli returned no peers.' \
  'This machine is in the network but sees no peers: check that the network name/secret match the host and that the host is running.'
log "Overlay peers visible: ${peer_rows} row(s)"

# ----------------------------------------------------- 2. inputs + token env
[ -n "$HOST_IP" ] || fail 'EASYTIER_HOST_OVERLAY_IPV4 is not set and --host-overlay-ip was not given.' \
  'Pass the HOST overlay IPv4 explicitly, e.g. --host-overlay-ip 10.144.144.1'
HOST_IP="$(require_ipv4 "$HOST_IP" '--host-overlay-ip')"
HOST_PORT="$(require_port "$HOST_PORT" '--host-mcp-port')"
ENDPOINT="http://$HOST_IP:$HOST_PORT/mcp"

TOKEN_VALUE="${MEMORY_DESK_MCP_TOKEN:-}"
[ -n "$TOKEN_VALUE" ] || fail 'MEMORY_DESK_MCP_TOKEN is not set in this shell.' \
  'Export it only: export MEMORY_DESK_MCP_TOKEN=<token from data/mcp-token on the host>. Do not put it in a file or on a command line.'
[ "${#TOKEN_VALUE}" -ge 32 ] || fail "MEMORY_DESK_MCP_TOKEN is only ${#TOKEN_VALUE} characters." \
  'It must match the host data/mcp-token value (32+ characters). The value was not printed.'
log "Bearer token: read from MEMORY_DESK_MCP_TOKEN, ${#TOKEN_VALUE} characters (not printed, not written)"

# --------------------------------------------- 3. endpoint + auth is enforced
log "Checking $ENDPOINT on the overlay..."
probe_body='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"memory-desk-probe","version":"0"}}}'
unset status
if command -v curl >/dev/null 2>&1; then
  # -w prints the status even when the connection fails (000); do not append a
  # fallback here or the value becomes "000000".
  status="$(curl -s -o /dev/null -w '%{http_code}' -m 8 \
    -H 'Content-Type: application/json' \
    --data "$probe_body" "$ENDPOINT" 2>/dev/null)" || true
  [ -n "$status" ] || status="000"
elif command -v wget >/dev/null 2>&1; then
  wget -q -O /dev/null --timeout=8 --header='Content-Type: application/json' \
    --post-data="$probe_body" "$ENDPOINT" 2>/dev/null || true
  status="unknown"
else
  fail 'Neither curl nor wget is available to probe the endpoint.' \
       'Install curl so the script can verify that Bearer auth is enforced before any registration.'
fi

case "$status" in
  401|403) log "OK: unauthenticated request was rejected (HTTP $status); Bearer auth is enforced" ;;
  000|000000|"") fail "Cannot reach $ENDPOINT over the overlay (connection failed)." \
                   'Confirm easytier-cli route shows the host, that the host started easytier-core with its overlay IPv4, and that no firewall blocks the tunnel. Nothing was registered.' ;;
  unknown) log 'WARN: could not read an HTTP status (wget); no registration happened yet.' ;;
  *) fail "The MCP endpoint answered an unauthenticated request with HTTP $status instead of 401/403." \
          'Bearer authentication is not being enforced, so do not connect. Investigate on the host first.' ;;
esac

# --------------------------------------------------- 4. build + show commands
DSH_ENTRY="- id: mcp-memory-desk
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: memory_desk
    transport: streamable-http
    url: $ENDPOINT
    headers:
      Authorization: !!js '\`Bearer \${process.env.MEMORY_DESK_MCP_TOKEN}\`'"

printf '\n'
log 'MCP endpoint for this client:'
printf '  %s\n' "$ENDPOINT"
printf '\n'
log 'Registration commands / entries (no token in any of them):'
printf '\n  [codex]\n'
printf '    codex mcp add memory-desk --url %s --bearer-token-env-var MEMORY_DESK_MCP_TOKEN\n' "$ENDPOINT"
printf '    note: config.toml gets url + bearer_token_env_var; the token stays in the env var.\n'
printf '\n  [claude]\n'
printf '    claude mcp add --transport http --header "Authorization: Bearer \\$MEMORY_DESK_MCP_TOKEN" memory-desk %s\n' "$ENDPOINT"
printf '    note: --env MEMORY_DESK_MCP_TOKEN also exposes the value to Claude Code for expansion;\n'
printf '          the token lives in your shell env, not in Claude Code config files.\n'
printf '\n  [dsh]\n'
printf '    patch id: mcp-memory-desk in the DSH profile (%s)\n' "$DSH_PROFILE"
printf '    note: DSH reads the token from process.env at connect time; the YAML holds no secret.\n'
printf '\n  DSH YAML entry (paste into the profile patch):\n\n'
printf '%s\n' "$DSH_ENTRY" | sed 's/^/    /'
printf '\n'

if [ "$APPLY" -eq 0 ]; then
  log 'Rehearsal only: nothing was registered. Re-run with --apply to write the configuration.'
  exit 0
fi

# ------------------------------------------------------------ 5. apply
declare -A RESULT=()
apply_codex() {
  if ! command -v codex >/dev/null 2>&1; then
    printf '  SKIP [codex]: codex is not on PATH. Run the printed command once it is installed.\n'
    RESULT[codex]=skipped; return 0
  fi
  log 'Registering with codex...'
  if ! out="$(codex mcp add memory-desk --url "$ENDPOINT" --bearer-token-env-var MEMORY_DESK_MCP_TOKEN 2>&1)"; then
    fail 'codex registration failed.' "Output: $(printf '%s' "$out" | head -5)"
  fi
  printf '%s' "$out" | grep -qi 'added' || printf '  WARN [codex]: succeeded but output lacked "added"; verify with "codex mcp list".\n'
  log 'OK [codex]: registered.'
  RESULT[codex]=ok
}
apply_claude() {
  if ! command -v claude >/dev/null 2>&1; then
    printf '  SKIP [claude]: claude is not on PATH. Run the printed command once it is installed.\n'
    RESULT[claude]=skipped; return 0
  fi
  log 'Registering with claude...'
  # Single quotes keep the literal ${MEMORY_DESK_MCP_TOKEN}: Claude Code
  # expands it itself. --env additionally passes the variable through, and
  # the value still comes from this shell's environment, never from a file.
  if ! out="$(claude mcp add --transport http \
      --header 'Authorization: Bearer ${MEMORY_DESK_MCP_TOKEN}' \
      --env "MEMORY_DESK_MCP_TOKEN=$TOKEN_VALUE" \
      memory-desk "$ENDPOINT" 2>&1)"; then
    fail 'claude registration failed.' "Output: $(printf '%s' "$out" | head -5 | sed "s/$TOKEN_VALUE/<REDACTED>/g")"
  fi
  printf '%s' "$out" | grep -qi 'added' || printf '  WARN [claude]: succeeded but output lacked "added"; verify with "claude mcp list".\n'
  log 'OK [claude]: registered.'
  RESULT[claude]=ok
}
apply_dsh() {
  if [ -z "$DSH_CONFIG" ]; then
    dsh_home="${DSH_HOME:-$HOME/.dsh}"
    candidate="$dsh_home/profiles/$DSH_PROFILE/cordis.patch.yml"
    [ -f "$candidate" ] && DSH_CONFIG="$candidate"
  fi
  if [ -z "$DSH_CONFIG" ] || [ ! -f "$DSH_CONFIG" ]; then
    printf '\n  SKIP [dsh]: no DSH profile patch file was found.\n'
    printf '    Looked for: %s/profiles/%s/cordis.patch.yml\n' "${DSH_HOME:-$HOME/.dsh}" "$DSH_PROFILE"
    printf '    Add the YAML entry printed above to your DSH profile by hand, then restart DSH.\n'
    RESULT[dsh]=skipped; return 0
  fi
  if grep -qE '^[[:space:]]*-[[:space:]]*id:[[:space:]]*mcp-memory-desk[[:space:]]*$' "$DSH_CONFIG"; then
    printf '  SKIP [dsh]: %s already contains patch id mcp-memory-desk.\n' "$DSH_CONFIG"
    RESULT[dsh]=skipped; return 0
  fi
  log "Appending the DSH MCP entry to $DSH_CONFIG"
  backup="$DSH_CONFIG.bak-$(date +%Y%m%d%H%M%S)"
  cp -p "$DSH_CONFIG" "$backup"
  [ -z "$(tail -c 1 "$DSH_CONFIG")" ] || printf '\n' >>"$DSH_CONFIG"
  printf '%s\n' "$DSH_ENTRY" >>"$DSH_CONFIG"
  log "OK [dsh]: entry added. Backup: $backup  Restart DSH to load it."
  RESULT[dsh]=ok
}

for c in "${CLIENT_LIST[@]}"; do
  case "$c" in
    codex) apply_codex ;;
    claude) apply_claude ;;
    dsh) apply_dsh ;;
  esac
done

printf '\n'
summary=""
for c in "${CLIENT_LIST[@]}"; do summary="$summary${summary:+, }$c=${RESULT[$c]:-unknown}"; done
log "Summary: $summary"
cat <<'TXT'
  The token is still only in $MEMORY_DESK_MCP_TOKEN. Keep it in your password
  manager; every client reads it from the environment.

  Verify each client sees the tools (namespace mcp__memory_desk__* in DSH):
    codex  mcp list
    claude mcp list
    /mcp   (inside DSH or Claude Code)
TXT
