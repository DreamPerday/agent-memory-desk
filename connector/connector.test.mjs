import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from './legacy-host-v1.3.0.mjs';
function appendTurn(events){
 const values=[['turn/start',{turn:1}],['step/start',{turn:1,step:0}],['user/message',{role:'user',source:{kind:'user'},content:[{type:'text',text:'fictional calibration 43 seconds'}]},'append'],['request/context',{provider:'openai',model:'gpt-synthetic'}],['assistant/message',{turn:1,step:0,message:{role:'assistant',source:{kind:'model',provider:'openai',model:'gpt-synthetic'},content:[{type:'text',text:'fictional response'}]}},'append'],['step/end',{turn:1,step:0}],['turn/end',{turn:1,reason:{kind:'completed'}}]];
 for(const[type,data,surfaceOp]of values)events.push({type,data,seq:events.length,time:10000+events.length,...surfaceOp?{surfaceOp}:{}});
}
async function fixture(fn){
 const dir=await mkdtemp(join(await realpath(tmpdir()),'memory-desk-connector-')),before=globalThis.fetch;
 await mkdir(join(dir,'ledgers'));await writeFile(join(dir,'token'),'a'.repeat(64));await writeFile(join(dir,'connector.json'),JSON.stringify({serverURL:'http://127.0.0.1:8436',tokenFile:join(dir,'token'),ledgerDir:join(dir,'ledgers')}));
 const events=[],tools=new Map(),projectTools=new Map(),listeners=new Map(),cleanups=[],rows=[],agents=[],sessions=new Map(),journals=new Map(),scopeDisposers=new Map();
 let lastPoll=[],reported=[],binding={id:'bind-synthetic',generation:'b'.repeat(32),sessionId:'session-synthetic',enabled:true};
 const childBinding=id=>({id:'bind-'+id,generation:'c'.repeat(32),sessionId:id,enabled:true,parentBindingId:binding.id});
 const activeBindings=()=>binding?[binding,...agents.filter(a=>a.parent).map(a=>childBinding(a.id))]:[];
 function makeAgent(id,sourceEvents,parent=null){
  const session={id,header:{version:4,id,createdAt:1,isSeeded:!!parent,delegationDepth:parent?1:0,cwd:'/fictional',...parent?{parentSession:parent.id}:{}},inheritedEventCount:0,get seq(){return sourceEvents.length;},requestContext:()=>({provider:'openai',model:'gpt-synthetic'})};
  const agent={id,parent};const disposers=[];scopeDisposers.set(agent,disposers);
  agent.ctx={effect:fn=>{const d=fn();disposers.push(d);return d;},tools:{register:t=>{const map=t.name==='memory_project'?projectTools:tools;assert.equal(map.has(agent),false);map.set(agent,t);return()=>map.delete(agent);}},systemPrompt:{section:()=>()=>{}}};
  agents.push(agent);sessions.set(id,session);journals.set(id,sourceEvents);return agent;
 }
 const a=makeAgent('session-synthetic',events),b={id:'session-unselected'};
 globalThis.fetch=async(url,opts)=>{
  assert.equal(opts.headers.authorization,'Bearer '+'a'.repeat(64));const input=JSON.parse(opts.body);
  if(url.endsWith('/poll')){await new Promise(r=>setTimeout(r,3));reported=input.sessions;lastPoll=input.statuses;return Response.json({ok:true,bindings:activeBindings()});}
  if(url.endsWith('/projects')){assert.ok(reported.some(s=>s.id===input.sessionId),'first member call must await its heartbeat');return Response.json({ok:true,result:{ok:true,projects:[{id:'project-synthetic',name:'Synthetic project',teamId:'team-synthetic'}],binding:activeBindings().find(b=>b.sessionId===input.sessionId)??null}});}
  if(!activeBindings().some(b=>b.id===input.bindingId&&b.generation===input.generation))return Response.json({ok:false,error:{code:'CONNECTION_REVOKED'}},{status:403});
  if(input.action==='create'){rows.push(structuredClone(input.record));return Response.json({ok:true,result:null});}
  if(input.action==='lookup')return Response.json({ok:true,result:rows.filter(r=>r.marker===input.record.marker).map(({marker,fragment})=>({marker,fragment}))});
  if(input.action==='search')return Response.json({ok:true,result:{ok:true,items:[{id:'synthetic-hit',text:'fictional reference',sourceSession:input.bindingId==='bind-synthetic'?a.id:agents.find(a=>'bind-'+a.id===input.bindingId)?.id}],partial:false}});
  throw Error('unexpected request');
 };
 const ctx={agents:{get:id=>agents.find(a=>a.id===id)??(id===b.id?b:undefined),list:()=>[...agents,b],roots:()=>agents.filter(a=>!a.parent)},sessions:{get:id=>sessions.get(id),flush:async()=>true},sessionPersistence:{open:async id=>({header:sessions.get(id).header,inheritedEventCount:0,read:async(start,len)=>({events:structuredClone(journals.get(id).slice(start,start+len))}),close:async()=>{}})},tools:{get:(_name,agent)=>tools.get(agent)},get:name=>name==='sessionTitle'?{get:s=>({title:s.id})}:name==='agentTeams'?{tryMembership:a=>({root:a.parent??a,role:a.parent?'teammate':'lead',name:a.parent?'tester':'lead'})}:undefined,on:(name,fn)=>{listeners.set(name,fn);return()=>listeners.delete(name);},effect:fn=>{const d=fn();cleanups.push(d);return d;}};
 const wait=async predicate=>{for(let i=0;i<200;i++){if(predicate())return;await new Promise(r=>setTimeout(r,10));}throw Error('timed out');};
 const trigger=agent=>listeners.get('session/event')(sessions.get(agent.id),journals.get(agent.id).at(-1));
 try{await apply(ctx,{settingsFile:join(dir,'connector.json')});await wait(()=>tools.has(a));await fn({a,b,ctx,tools,projectTools,events,rows,wait,trigger:()=>trigger(a),revoke:()=>{binding=null;},lastPoll:()=>lastPoll,createMember:async()=>{const childEvents=[],child=makeAgent('56e89a2f-ae68-4fad-bc7d-ffe18252b136',childEvents,a);await listeners.get('agent/created')({agent:child});return{agent:child,events:childEvents,trigger:()=>trigger(child),dispose:async()=>{for(const d of scopeDisposers.get(child))await d();}};},dispose:async()=>{for(const d of cleanups.splice(0))await d();}});}
 finally{for(const d of cleanups)await d();globalThis.fetch=before;assert.ok((await realpath(dir)).includes('memory-desk-connector-'));await rm(dir,{recursive:true});}
}
test('exact selected session receives scoped recall, completed GPT text syncs once',async()=>fixture(async f=>{
 assert.equal(f.tools.get(f.b),undefined);
 assert.equal((await f.projectTools.get(f.a).execute({action:'list'},{agent:f.a,signal:new AbortController().signal})).projects[0].name,'Synthetic project');
 assert.equal((await f.tools.get(f.a).execute({query:'x'},{agent:f.b,signal:new AbortController().signal})).error,'CONNECTION_REVOKED');
 assert.equal((await f.tools.get(f.a).execute({query:'x'},{agent:f.a,signal:new AbortController().signal})).ok,true);
 appendTurn(f.events);f.trigger();await f.wait(()=>f.rows.length===2);f.trigger();await new Promise(r=>setTimeout(r,40));assert.equal(f.rows.length,2);
 await f.dispose();assert.equal(f.tools.size,0);
}));
test('server revocation blocks recall immediately before local polling catches up',async()=>fixture(async f=>{
 f.revoke();const value=await f.tools.get(f.a).execute({query:'x'},{agent:f.a,signal:new AbortController().signal});assert.equal(value.ok,false);assert.equal(value.error,'CONNECTION_REVOKED');
}));
test('DSH member first call waits for metadata; its own tool and final completed turn drain before normal scope disposal',async()=>fixture(async f=>{
 const member=await f.createMember(),a=member.agent;
 const status=await f.projectTools.get(a).execute({action:'status'},{agent:a,signal:new AbortController().signal});assert.equal(status.binding.sessionId,a.id);assert.equal(status.binding.parentBindingId,'bind-synthetic');
 assert.ok(f.tools.has(a));assert.notEqual(f.tools.get(a),f.tools.get(f.a));
 appendTurn(member.events);member.trigger();await member.dispose();
 assert.equal(f.rows.length,2);assert.ok(f.rows.every(r=>r.fragment.sessionId===a.id));assert.equal(f.tools.has(a),false);
 assert.equal(f.lastPoll().find(x=>x.bindingId===status.binding.id).status.confirmed,2);
}));
