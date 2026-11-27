// ASCII-path launcher for the Memory Desk read-only MCP server (stdio mode).
//
// Why this exists: the project lives under D:\养猪\软件编写调试\memory-desk
// (non-ASCII). MCP configuration writers on Windows (for example `codex mcp add`)
// mangle those characters into mojibake, so the configured command path cannot be
// found. This launcher has an ASCII path and imports the real server, where Node
// handles the UTF-8 path correctly.
//
// Point clients at:  <node.exe> C:\md-mcp\start.mjs
//
// The project is chosen in this order:
//   1. MEMORY_DESK_PROJECT (a bind- id or an agt- id)
//   2. --project <id>
//   3. data/mcp-project.txt — the same default the HTTP endpoint (8770) uses, so a
//      client that cannot set an environment variable or a URL still reads one
//      project instead of failing with PROJECT_AMBIGUOUS.
// Without any of them the server needs exactly one connected project and reports
// PROJECT_AMBIGUOUS otherwise, which is misleading when several are connected.
import {readFileSync} from 'node:fs';

const DATA_DIR = 'D:\\养猪\\软件编写调试\\memory-desk\\data';
const SERVER = 'file:///D:/养猪/软件编写调试/memory-desk/mcp-server.mjs';
const PIN_FILE = `${DATA_DIR}\\mcp-project.txt`;

const argv = process.argv.slice(2);
const flagIndex = argv.indexOf('--project');
const fromArgv = flagIndex >= 0 ? argv[flagIndex + 1] : undefined;

let fromFile;
try {
  const pinned = readFileSync(PIN_FILE, 'utf8').trim();
  if (pinned) fromFile = pinned;
} catch {
  // No pinned default: fall through to the server's own single-project rule.
}

const projectId = process.env.MEMORY_DESK_PROJECT || fromArgv || fromFile || undefined;

const {createMcpServer, runStdio} = await import(SERVER);
const app = await createMcpServer({dataDir: DATA_DIR, ...(projectId ? {projectId} : {})});

// Nothing configured: do not let the first tool call fail with PROJECT_AMBIGUOUS, which
// reads like a defect. State the situation and the choices, so the model asks instead of
// guessing or silently continuing without memory.
if (!projectId) {
 const original = app.handleRaw.bind(app);
 app.handleRaw = async (raw, ctx = {}) => {
  const reply = await original(raw, ctx);
  if (!reply || reply.error) return reply;
  const result = reply.result;
  if (!result?.isError) return reply;
  let parsed; try { parsed = JSON.parse(result.content?.[0]?.text ?? 'null'); } catch { parsed = null; }
  if (parsed?.error !== 'PROJECT_AMBIGUOUS' && parsed?.error !== 'PROJECT_UNBOUND') return reply;
  const hint = {
   error: 'PROJECT_NOT_SELECTED',
   message: 'This client has no project selected. Ask the user which they want before doing memory work: (a) create a new project with create_project, (b) bind an existing one with use_project, or (c) continue without project memory. Do not choose for them.',
   options: ['create_project', 'use_project', 'none'],
   projects: parsed.projects ?? [],
  };
  return { ...reply, result: { ...result, isError: true, content: [{ type: 'text', text: JSON.stringify(hint) }] } };
 };
}
await runStdio(app);
