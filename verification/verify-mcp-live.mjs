// Real stdio check of the read-only MCP server against live local data.
// Read-only tool calls only; prints no memory text and no secrets.
import {spawn} from 'node:child_process';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const extra=process.argv.includes('--project')?['--project',process.argv[process.argv.indexOf('--project')+1]]:[];
const child=spawn(process.execPath,[join(root,'mcp-server.mjs'),'--data-dir',join(root,'data'),...extra],{stdio:['pipe','pipe','pipe']});
let buffer='',id=0,stderr='';
const pending=new Map();
child.stderr.on('data',c=>{stderr+=c;});
child.stdout.on('data',chunk=>{
 buffer+=chunk;let i;
 while((i=buffer.indexOf('\n'))>=0){
  const line=buffer.slice(0,i).trim();buffer=buffer.slice(i+1);
  if(!line)continue;
  let reply;try{reply=JSON.parse(line);}catch{continue;}
  const done=pending.get(reply.id);if(done){pending.delete(reply.id);done(reply);}
 }
});
const request=(method,params)=>new Promise((res,rej)=>{
 const callId=++id;pending.set(callId,res);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:callId,method,params})+'\n');
 setTimeout(()=>{if(pending.delete(callId))rej(new Error('timeout '+method));},45000);
});
const call=async(name,args)=>{
 const r=await request('tools/call',{name,arguments:args});
 const text=r.result?.content?.[0]?.text??'';
 let parsed=null;try{parsed=JSON.parse(text);}catch{}
 return {isError:r.result?.isError===true,error:r.error?.code??parsed?.code??null,text,parsed};
};
try{
 const init=await request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'verify',version:'1'}});
 const tools=await request('tools/list',{});
 const names=(tools.result?.tools??[]).map(t=>t.name);
 const core=await call('core_read',{});
 const scenes=await call('scenario_ls',{});
 const knowledge=await call('knowledge_list',{});
 const injected=await call('core_read',{agent_id:'attacker'});
 const write=await call('memory_add',{messages:[{role:'user',content:'x'}]});
 const report={protocolVersion:init.result?.protocolVersion,tools:names,
  coreChars:typeof core.parsed?.result?.content==='string'?core.parsed.result.content.length:0,
  sceneEntries:Array.isArray(scenes.parsed?.result?.entries)?scenes.parsed.result.entries.length:null,
  knowledgeItems:Array.isArray(knowledge.parsed?.result?.items)?knowledge.parsed.result.items.length:null,
  injectedTenantFieldRejected:injected.error===-32602||injected.parsed?.code==='INVALID_PARAMS'||injected.isError===true,
  writeOperationRejected:write.error===-32602||write.parsed?.code==='UNKNOWN_TOOL'||write.isError===true,
  stderrHasSecret:/[a-f0-9]{64}/.test(stderr)};
 console.log(JSON.stringify(report));
}catch(e){console.error('probe failed: '+e.message);process.exitCode=1;}
finally{child.stdin.end();setTimeout(()=>child.kill(),500);}
