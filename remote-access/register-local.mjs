// Register the local read-only MCP server with installed clients.
// Usage: node remote-access/register-local.mjs [--check]
// Only runs `<client> mcp add`; never starts or stops services.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readdirSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const run=promisify(execFile);
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const node=process.execPath;
const args=[join(root,'mcp-server.mjs'),'--data-dir',process.env.MEMORY_DESK_DATA_DIR??join(root,'data')];
const check=process.argv.includes('--check');
function firstFile(dir,name){
 try{const hit=readdirSync(dir,{recursive:true}).find(f=>typeof f==='string'&&f.endsWith(name));
  return hit?join(dir,hit):null;}catch{return null;}
}
const candidates=[
 {name:'Codex / ChatGPT',exe:firstFile(join(process.env.LOCALAPPDATA??'','OpenAI','Codex','bin'),'codex.exe'),
  argv:['mcp','add','tencent-memory','--',node,...args]},
 {name:'Claude Code',exe:firstFile(process.env.APPDATA??'',join('npm','claude.cmd')),argv:['mcp','add','--scope','user','tencent-memory','--',node,...args]},
];
for(const item of candidates){
 if(!item.exe){console.log('[skip] '+item.name+': not installed');continue;}
 console.log((check?'[check] ':'[add] ')+item.name+': '+item.exe+' '+item.argv.join(' '));
 if(check)continue;
 try{const {stdout,stderr}=await run(item.exe,item.argv,{windowsHide:true,timeout:60000});
  if(stdout.trim())console.log(stdout.trim());if(stderr.trim())console.error(stderr.trim());}
 catch(e){console.error('[failed] '+item.name+': '+String(e.stderr||e.message).split('\n')[0]);process.exitCode=1;}
}
console.log('[note] DSH CLI: add an @deepseek-ai/dsh-mcp-client row (transport stdio, serverName tencent-memory, command '+node+', args '+JSON.stringify(args)+') to C:\\Users\\Administrator\\.dsh\\profiles\\desktop\\cordis.patch.yml');
