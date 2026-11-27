import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {dirname,join,resolve,sep,extname} from 'node:path';
import {createOfficialPanelProxy} from './official-panel-proxy.mjs';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {openStore,fail} from './store.mjs';
import {createBackend} from './backend.mjs';
import {createAutoWikiRuntime} from './auto-wiki-runtime.mjs';
const appDir=dirname(fileURLToPath(import.meta.url));
const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const body=async (req,limit=512*1024)=>{
 if(!/^application\/json(?:\s*;.*)?$/i.test(req.headers['content-type']??''))throw fail('JSON_REQUIRED');
 let chunks=[],size=0;for await(const b of req){size+=b.length;if(size>limit)throw fail('BODY_TOO_LARGE');chunks.push(b);}
 let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw fail('INVALID_JSON');}
 if(!value||typeof value!=='object'||Array.isArray(value))throw fail('INVALID_JSON');return value;
};
export async function startServer({dataDir=process.env.MEMORY_DESK_DATA_DIR??join(appDir,'data'),port=8436,host='127.0.0.1',fetch=globalThis.fetch,autoWikiEnabled=false}={}){
 if(!['127.0.0.1','::1'].includes(host))throw fail('LOOPBACK_ONLY');
 const store=await openStore(dataDir);
 const backend=createBackend({...store,fetch});
 const cookieToken=randomBytes(32).toString('hex'),csrf=randomBytes(32).toString('hex');
 const authenticateLocal=req=>{const match=(req.headers.cookie??'').split(';').map(s=>s.trim()).find(s=>s.startsWith('memory_desk='));return equal(match?.slice('memory_desk='.length),cookieToken);};
 const panel=createOfficialPanelProxy({getSettings:store.getSettings,fetch,authenticateLocal});
 let actualPort=port,autoWiki=null;
 const safeSettings=()=>{const s=store.getSettings();return {coreURL:s.coreURL,proxyURL:s.proxyURL,panelURL:s.panelURL,defaultTeamId:s.defaultTeamId,agentSelection:s.agentSelection!==false,autoJoinMembers:s.autoJoinMembers!==false,credentialConfigured:!!(s.userKey||s.userKeyFile)};};
 const snapshot=()=>({ok:true,version:'2.0.2',settings:safeSettings(),connector:store.connectorStatus(),sessions:store.getSessions(),bindings:store.getBindings(),autoWiki:autoWiki?.status()??[]});
 const server=createServer(async(req,res)=>{
  const send=(status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
  for(const [k,v]of Object.entries({'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; frame-src 'self' blob:; media-src 'self' blob: data:; object-src 'self' blob:; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"}))res.setHeader(k,v);
  try{
   const origin=`http://${req.headers.host}`;
   const hosts=new Set([`127.0.0.1:${actualPort}`,`localhost:${actualPort}`,`[::1]:${actualPort}`]);
   if(!hosts.has(req.headers.host))throw fail('INVALID_HOST');
   const url=new URL(req.url,origin);
   if(url.pathname.startsWith('/bridge/')){
    if(req.method!=='POST'||req.headers.origin||!equal(req.headers.authorization,'Bearer '+store.bridgeToken))throw fail('BRIDGE_AUTH_REQUIRED');
    const input=await body(req,url.pathname==='/bridge/official'?10*1024*1024:512*1024);
    if(url.pathname==='/bridge/poll')return send(200,store.poll(input));
    if(url.pathname==='/bridge/projects'){
     const session=store.getSessions().find(s=>s.id===input.sessionId&&s.eligible);
     if(!session)throw fail('SESSION_NOT_REPORTED','DSH 尚未报告该成员，稍后重试。');
      if(store.getSettings().agentSelection===false&&!['status','disconnect'].includes(input.action))throw fail('PROJECT_SELECTION_DISABLED');
     const current=store.getBindings().find(b=>b.enabled&&b.sessionId===session.id);
     if(input.action==='status'){
      const optedOut=(store.getMemoryOptOut?.()??[]).includes(session.id);
      return send(200,{ok:true,result:{ok:true,binding:current??null,optedOut}});
     }
     // Opting out is a per-conversation decision: this conversation stops reading and
     // writing project memory, and no teammate is auto-joined under it. It does not
     // touch any other conversation, the project itself, or the team.
     if(input.action==='optOut'){
      if(typeof input.optOut!=='boolean')throw fail('INVALID_INPUT');
      const result=await store.optOutSession({sessionId:session.id,optOut:input.optOut});
      return send(200,{ok:true,result});
     }
     if(input.action==='create'){
      if(typeof input.name!=='string'||!input.name.trim()||input.name.trim().length>120||
         (input.teamId!==undefined&&(typeof input.teamId!=='string'||input.teamId.length>256)))throw fail('INVALID_INPUT');
      const catalog=await backend.catalog();
      let teamId=input.teamId;
      if(teamId===undefined){ if(catalog.teams.length!==1)throw fail('TEAM_REQUIRED','存在多个 team，请在 create 时提供 teamId。'); teamId=catalog.teams[0].id; }
      if(!catalog.teams.some(team=>team.id===teamId))throw fail('TEAM_NOT_FOUND');
      const parent=session.parentSessionId&&store.getBindings().find(b=>b.enabled&&b.sessionId===session.parentSessionId);
      if(parent&&parent.teamId!==teamId)throw fail('MEMBER_PROJECT_LOCKED','团队成员应跟随主对话的项目；请在主对话切换项目。');
      const created=await backend.handle('/api/memories',{teamId,name:input.name.trim()});
      // Bind the new project to this conversation immediately, so one call is enough.
      const bound=await backend.handle('/api/bindings',{sessionId:session.id,agentId:created.memory.id,teamId});
      return send(200,{ok:true,result:{ok:true,created:created.memory,binding:bound.binding??null}});
     }
     if(input.action==='list'){
      const catalog=await backend.catalog();
      // Attach an L3 excerpt so the caller can tell projects apart before binding;
      // a summary failure only degrades that row, it never fails the list.
      const projects=await backend.projectSummaries(catalog.memories).catch(()=>catalog.memories);
      return send(200,{ok:true,result:{ok:true,teams:catalog.teams,projects:projects.map(m=>({id:m.id,name:m.name,teamId:m.teamId,summary:m.summary??null,hasMemory:m.hasMemory??null,updatedAt:m.updatedAt??null})),current:current?.agentId??null}});
     }
     if(input.action==='disconnect'){
      if(current)await store.mutateBinding('disconnect',{id:current.id,bindingGrant:true});return send(200,{ok:true,result:{ok:true,disconnected:true}});
     }
     if(input.action==='connect'){
      const catalog=await backend.catalog(),project=catalog.memories.find(m=>m.id===input.projectId);
      if(!project)throw fail('PROJECT_NOT_FOUND');
      const parent=session.parentSessionId&&store.getBindings().find(b=>b.enabled&&b.sessionId===session.parentSessionId);
      if(parent&&(parent.agentId!==project.id||parent.teamId!==project.teamId))throw fail('MEMBER_PROJECT_LOCKED','团队成员应跟随主对话的项目；请在主对话切换项目。');
      const result=await backend.handle('/api/bindings',{sessionId:session.id,agentId:project.id,teamId:project.teamId});
      return send(200,{ok:true,result});
     }
     throw fail('INVALID_PROJECT_ACTION');
    }
    // Creating a project from a remote client. It has no DSH session, so the session
    // eligibility rules used by the connector cannot apply; the backend validates
    // ownership, then creates an explicit remote binding so the new project is readable
    // immediately from that device.
    if(url.pathname==='/bridge/remote'){
     if(input.action==='create'){
      if(typeof input.name!=='string'||!input.name.trim()||input.name.trim().length>120||
         (input.teamId!==undefined&&(typeof input.teamId!=='string'||input.teamId.length>256)))throw fail('INVALID_INPUT');
      const catalog=await backend.catalog();
      let teamId=input.teamId;
      if(teamId===undefined){ if(catalog.teams.length!==1)throw fail('TEAM_REQUIRED','存在多个 team，请在 create 时提供 teamId。'); teamId=catalog.teams[0].id; }
      if(!catalog.teams.some(team=>team.id===teamId))throw fail('TEAM_NOT_FOUND');
      const created=await backend.handle('/api/memories',{teamId,name:input.name.trim()});
      const bound=await backend.handle('/api/remote-bindings',{agentId:created.memory.id,teamId,name:input.name.trim()});
      return send(200,{ok:true,result:{ok:true,created:created.memory,binding:bound.binding??null,path:'/mcp/'+created.memory.id}});
     }
     if(input.action==='list'){
      const bindings=store.getBindings().filter(b=>b.enabled===true&&b.remote===true);
      return send(200,{ok:true,result:{ok:true,bindings:bindings.map(b=>({bindingId:b.id,projectId:b.agentId,teamId:b.teamId,title:b.title??null,createdAt:b.createdAt??null,path:'/mcp/'+b.agentId}))}});
     }
     throw fail('INVALID_REMOTE_ACTION');
    }
    // Read-only project directory for the MCP bridge: names plus an L3 excerpt, so a
    // caller can tell projects apart. Read-only and owned projects only.
    if(url.pathname==='/bridge/catalog'){
     const catalog=await backend.catalog();
     const projects=await backend.projectSummaries(catalog.memories).catch(()=>catalog.memories);
     const connected=new Set(store.getBindings().filter(b=>b.enabled===true&&!b.legacy).map(b=>b.agentId));
     return send(200,{ok:true,result:{ok:true,teams:catalog.teams,
      projects:projects.map(m=>({id:m.id,name:m.name,teamId:m.teamId,summary:m.summary??null,hasMemory:m.hasMemory??null,updatedAt:m.updatedAt??null,connected:connected.has(m.id)}))}});
    }
    if(url.pathname==='/bridge/memory')return send(200,{ok:true,result:await backend.bridgeMemory(input)});
    if(url.pathname==='/bridge/official')return send(200,{ok:true,result:await backend.bridgeOfficial(input)});
    throw fail('NOT_FOUND');
   }
   if(req.headers.origin&&req.headers.origin!==origin)throw fail('ORIGIN_DENIED');
   if(req.headers['sec-fetch-site']&&!['same-origin','none'].includes(req.headers['sec-fetch-site']))throw fail('ORIGIN_DENIED');
   if(url.pathname==='/health'&&req.method==='GET')return send(200,{ok:true,application:'Memory Desk',version:'2.0.2'});
   if(url.pathname.startsWith('/api/v1/'))return await panel.handle(req,res);
   if(url.pathname==='/api/bootstrap'&&['GET','POST'].includes(req.method)){
    res.setHeader('set-cookie',`memory_desk=${cookieToken}; HttpOnly; SameSite=Strict; Path=/`);return send(200,{...snapshot(),csrf});
   }
   if(url.pathname.startsWith('/api/')){
    const cookies=Object.fromEntries((req.headers.cookie??'').split(';').map(s=>s.trim().split('=')));
    if(!equal(cookies.memory_desk,cookieToken))throw fail('LOGIN_REQUIRED');
    if(url.pathname==='/api/state'&&req.method==='GET')return send(200,snapshot());
    if(req.method!=='POST')throw fail('METHOD_NOT_ALLOWED');
    if(!equal(req.headers['x-memory-csrf'],csrf))throw fail('CSRF_REQUIRED');
    if(url.pathname==='/api/panel-session')return send(200,await panel.localSession());
    return send(200,await backend.handle(url.pathname,await body(req)));
   }
   if(req.method!=='GET'&&req.method!=='HEAD')throw fail('METHOD_NOT_ALLOWED');
   const files={'/':['index.html','text/html'],'/index.html':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css'],'/icon.svg':['icon.svg','image/svg+xml']};
   const officialRoot=resolve(appDir,'official-panel','dist');
   let relative=decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname);
   if(relative.includes('\\')||relative.includes('\0')||relative.split('/').includes('..'))throw fail('NOT_FOUND');
   const candidate=resolve(officialRoot,'.'+relative);
   const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.wasm':'application/wasm','.pdf':'application/pdf'};
   let bytes,mime=types[extname(candidate).toLowerCase()];
   if(candidate.startsWith(officialRoot+sep)&&mime){try{bytes=await readFile(candidate);}catch(e){if(!['ENOENT','EISDIR'].includes(e.code))throw e;}}
   if(!bytes){
      const target=files[url.pathname];
      if(!target)throw fail('NOT_FOUND');
      // official-panel/dist is a build artifact and may be absent (fresh clone, or lost
      // files). Fall back to public/ so the panel stays usable; the official build still
      // wins whenever it exists.
      try{bytes=await readFile(join(appDir,'public',target[0]));}catch{throw fail('NOT_FOUND');}
      mime=target[1]+'; charset=utf-8';
    }
   res.writeHead(200,{'content-type':mime});res.end(req.method==='HEAD'?undefined:bytes);
  }catch(e){
   const known=/^[A-Z_]{1,48}$/.test(e?.code??'');const code=known?e.code:'OPERATION_FAILED';
   const status=['LOGIN_REQUIRED','BRIDGE_AUTH_REQUIRED'].includes(code)?401:['CSRF_REQUIRED','ORIGIN_DENIED','INVALID_HOST','USER_ACTION_REQUIRED'].includes(code)?403:code==='NOT_FOUND'?404:400;
   send(status,{ok:false,error:{code,message:known&&e.message!==code?e.message:'操作未完成，请检查连接设置后重试。'}});
  }
 });
 server.requestTimeout=300000;server.headersTimeout=15000;
 try{await new Promise((r,j)=>{server.once('error',j);server.listen(port,host,r);});}catch(e){store.close();throw e;}
 actualPort=server.address().port;
 if(autoWikiEnabled){autoWiki=createAutoWikiRuntime({store,backend,fetch});autoWiki.start();}
 return {server,store,backend,url:`http://127.0.0.1:${actualPort}`,close:async()=>{await autoWiki?.close();await new Promise(r=>server.close(r));store.close();}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const arg=name=>{const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:undefined;};
 try{const app=await startServer({dataDir:arg('--data-dir'),port:Number(arg('--port')??process.env.MEMORY_DESK_PORT??8436),autoWikiEnabled:true});console.log('Memory Desk 已启动 / ready: '+app.url);console.log('保持此窗口运行；按 Ctrl+C 停止。');let closing=false;for(const s of ['SIGINT','SIGTERM'])process.on(s,async()=>{if(closing)return;closing=true;await app.close();process.exit(0);});}
 catch(e){console.error(e.code==='EADDRINUSE'?'端口已被占用，请打开现有 Memory Desk 或用 --port 选择其他端口。':'Memory Desk 启动失败，请检查 Node 24 和数据目录。');process.exitCode=1;}
}
