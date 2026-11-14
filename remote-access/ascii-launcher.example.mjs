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
