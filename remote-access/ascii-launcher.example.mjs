// ASCII-path launcher for the Memory Desk read-only MCP server (stdio mode).
//
// WHY: on Windows, tools that write MCP configuration (for example
// `codex mcp add`) can mangle a non-ASCII project path such as
// D:\养猪\软件编写调试\memory-desk into mojibake, so the configured command is
// not found and the server never starts. Copy this file to an ASCII-only folder
// (for example C:\md-mcp\start.mjs), fix the two constants below, and point
// every client at `node C:\md-mcp\start.mjs` instead of the real path.
//
// Node itself handles the UTF-8 path correctly once it is inside the script.
const DATA_DIR = 'D:\\<project-dir>\\memory-desk\\data';
const SERVER = 'file:///D:/<project-dir>/memory-desk/mcp-server.mjs';

const {createMcpServer, runStdio} = await import(SERVER);
const app = await createMcpServer({dataDir: DATA_DIR});
await runStdio(app);

// The project this client reads. Set MEMORY_DESK_PROJECT (a bind- id or an agt- id) or
// pass --project <id>. Without one, the server requires exactly one connected project
// and answers PROJECT_AMBIGUOUS whenever several are connected.
const argv = process.argv.slice(2);
const flagIndex = argv.indexOf('--project');
const fromArgv = flagIndex >= 0 ? argv[flagIndex + 1] : undefined;
const projectId = process.env.MEMORY_DESK_PROJECT || fromArgv || undefined;

const { createMcpServer, runStdio } = await import(SERVER_URL);
const app = await createMcpServer({ dataDir: DATA_DIR, ...(projectId ? { projectId } : {}) });
await runStdio(app);