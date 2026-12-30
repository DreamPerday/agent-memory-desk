import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startServer} from './server.mjs';
import {request} from 'node:http';
async function fixture(fn){
 const dir=await mkdtemp(join(await realpath(tmpdir()),'memory-desk-test-'));
 const app=await startServer({dataDir:dir,port:0,fetch:async()=>{throw Error('No network in fixture');}});
 try{await fn(app);}finally{await app.close();assert.ok((await realpath(dir)).includes('memory-desk-test-'));await rm(dir,{recursive:true});}
}
async function browser(app){const r=await fetch(app.url+'/api/bootstrap');const data=await r.json();return {data,cookie:r.headers.get('set-cookie').split(';')[0],csrf:data.csrf};}
const post=(app,path,body,headers={})=>fetch(app.url+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});

test('automatic wiki starts and closes with an empty isolated project store',async()=>{
 const dir=await mkdtemp(join(await realpath(tmpdir()),'memory-desk-test-'));
 const app=await startServer({dataDir:dir,port:0,autoWikiEnabled:true,fetch:async()=>{throw Error('No network in fixture');}});
 try{const b=await browser(app);assert.deepEqual(b.data.autoWiki,[]);}finally{await app.close();await rm(dir,{recursive:true});}
});

test('standalone UI served with CSP, empty onboarding and no secrets or connector token',async()=>fixture(async app=>{
 const ui=await fetch(app.url);assert.equal(ui.status,200);assert.match(ui.headers.get('content-security-policy'),/script-src 'self'/);
 const b=await browser(app);assert.equal(b.data.ok,true);assert.equal(b.data.settings.credentialConfigured,false);assert.equal(b.data.connector.online,false);
 assert.equal(JSON.stringify(b.data).includes(app.store.bridgeToken),false);
 assert.equal((await fetch(app.url+'/api/state')).status,401);
 assert.equal((await fetch(app.url+'/api/state',{headers:{cookie:b.cookie}})).status,200);
}));

test('browser changes require cookie, CSRF and same origin; no CORS bypass',async()=>fixture(async app=>{
 const b=await browser(app);
 assert.equal((await post(app,'/api/settings',{})).status,401);
 assert.equal((await post(app,'/api/settings',{},{cookie:b.cookie})).status,403);
 assert.equal((await post(app,'/api/settings',{},{cookie:b.cookie,'x-memory-csrf':b.csrf,origin:'https://attacker.invalid'})).status,403);
 assert.equal((await fetch(app.url+'/api/bootstrap',{headers:{'sec-fetch-site':'cross-site'}})).status,403);
}));

test('bridge requires separate pairing token, rejects browser origin and API cookie',async()=>fixture(async app=>{
 const b=await browser(app),input={connectorId:'dsh-local',sessions:[],statuses:[]};
 assert.equal((await post(app,'/bridge/poll',input,{cookie:b.cookie,'x-memory-csrf':b.csrf})).status,401);
 assert.equal((await post(app,'/bridge/poll',input,{authorization:'Bearer '+app.store.bridgeToken,origin:app.url})).status,401);
 const good=await post(app,'/bridge/poll',input,{authorization:'Bearer '+app.store.bridgeToken});assert.equal(good.status,200);assert.equal((await good.json()).ok,true);
 assert.equal(app.store.connectorStatus().online,true);
}));

test('explicit session connection freezes a generation, revoke keeps history and reconnect creates a fresh ledger',async()=>fixture(async app=>{
 const s={id:'session-synthetic',title:'Synthetic',live:true,eligible:true};
 app.store.poll({connectorId:'dsh-local',sessions:[s],statuses:[]});
 const input={bindingGrant:true,sessionId:s.id,agentId:'agent-synthetic',teamId:'team-synthetic',userId:'user-synthetic'};
 await assert.rejects(app.store.mutateBinding('connect',{...input,bindingGrant:false}),{code:'USER_ACTION_REQUIRED'});
 const a=await app.store.mutateBinding('connect',input);assert.equal((await app.store.mutateBinding('connect',input)).id,a.id);
 await app.store.mutateBinding('disconnect',{id:a.id,bindingGrant:true});
 const b=await app.store.mutateBinding('connect',input);assert.notEqual(b.id,a.id);assert.notEqual(b.generation,a.generation);assert.equal(app.store.getBindings().length,2);
 app.store.poll({connectorId:'dsh-local',sessions:[s],statuses:[{bindingId:a.id,generation:a.generation,status:{phase:'ready',confirmed:99,buckets:[]}}]});
 assert.equal(app.store.getBindings().find(x=>x.id===a.id).status.confirmed,0);
}));

test('project members inherit one project without creating per-member memory assets; revoke cascades',async()=>fixture(async app=>{
 const root={id:'session-project-lead',title:'Project lead',eligible:true,live:true},member={id:'56e89a2f-ae68-4fad-bc7d-ffe18252b136',title:'Member',eligible:true,live:true,parentSessionId:root.id};
 const poll=()=>app.store.poll({connectorId:'dsh-local',sessions:[root,member],statuses:[]});poll();
 const lead=await app.store.mutateBinding('connect',{bindingGrant:true,sessionId:root.id,agentId:'project-one',teamId:'team-one',userId:'user-one'});poll();
 const child=app.store.getBindings().find(b=>b.sessionId===member.id);assert.equal(child.agentId,lead.agentId);assert.equal(child.parentBindingId,lead.id);assert.notEqual(child.generation,lead.generation);
 await app.store.mutateBinding('disconnect',{id:child.id,bindingGrant:true});poll();assert.equal(app.store.getBindings().filter(b=>b.enabled&&b.sessionId===member.id).length,0);
 await assert.rejects(app.store.mutateBinding('connect',{bindingGrant:true,sessionId:member.id,agentId:'project-other',teamId:'team-one',userId:'user-one'}),{code:'MEMBER_PROJECT_LOCKED'});
 await app.store.mutateBinding('connect',{bindingGrant:true,sessionId:member.id,agentId:'project-one',teamId:'team-one',userId:'user-one'});
 await app.store.mutateBinding('disconnect',{id:lead.id,bindingGrant:true});assert.equal(app.store.getBindings().filter(b=>b.enabled).length,0);
}));

test('new conversations can inspect project state using only the private connector capability',async()=>fixture(async app=>{
 app.store.poll({connectorId:'dsh-local',sessions:[{id:'session-new-conversation',title:'New',eligible:true,live:true}],statuses:[]});
 const result=await post(app,'/bridge/projects',{sessionId:'session-new-conversation',action:'status'},{authorization:'Bearer '+app.store.bridgeToken});
 assert.deepEqual((await result.json()).result,{ok:true,binding:null,optedOut:false});
 const forged=await post(app,'/bridge/projects',{sessionId:'session-unreported',action:'status'},{authorization:'Bearer '+app.store.bridgeToken});assert.equal(forged.status,400);
}));

test('malformed bridge payload and traversal paths fail without reading arbitrary files',async()=>fixture(async app=>{
 const bad=await post(app,'/bridge/poll',{connectorId:'other',sessions:[],statuses:[]},{authorization:'Bearer '+app.store.bridgeToken});assert.equal(bad.status,400);
 assert.equal((await fetch(app.url+'/../store.mjs')).status,404);
 const status=await new Promise((done,reject)=>{const r=request(app.url+'/api/state',{headers:{host:'evil.invalid'}},res=>{res.resume();done(res.statusCode);});r.on('error',reject);r.end();});assert.equal(status,403);
}));
