# Local client access: read-only MCP

Status: implemented and verified against the live local Agent Memory. Clients can read; they cannot write.

## Verified on this computer

- ChatGPT/Codex registered: `codex mcp add tencent-memory -- <node> mcp-server.mjs --data-dir data`
- Real stdio call returned the project L3 profile (3893 chars) and 14 L2 scene entries.
- Tenant-shaped arguments (`agent_id`, `team_id`, `user_id`, `session_id`, URL, binding, operation) and write tools are rejected before any upstream call.
- HTTP mode: `/health` and `/mcp` require a Bearer token (401 without), browser `Origin` is refused (403), a valid token returns 200 with 13 read-only tools.

Evidence: `verification/mcp-live-proof.json`.

## What each client needs

| Client | How |
|---|---|
| ChatGPT / Codex | `node remote-access/register-local.mjs` (runs `codex mcp add ...`), then restart the app |
| Claude Code | `claude mcp add --scope user tencent-memory -- <node> mcp-server.mjs --data-dir data` |
| DSH CLI | `@deepseek-ai/dsh-mcp-client` row in the profile patch: `transport: stdio`, command = node, args = `mcp-server.mjs --data-dir data [--project bind-<uuid>]` |
| Another computer | Publish only the HTTP MCP port over EasyTier; see `docs/easytier.md` |

## Selecting a project

Exactly one enabled project is chosen automatically. With several connected projects, pass `--project bind-<uuid>`; otherwise every read returns `PROJECT_AMBIGUOUS`.

## Open issues

`mcp-server.test.mjs` currently has 3 of 42 simulated cases failing. All three concern the same policy question — whether an oversized or unexpected relay response should be truncated and returned or reported as an error — and the test doubles and the implementation disagree on that; the live reads above are unaffected. Resolve before relying on `npm test` as a gate.
