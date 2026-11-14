import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,readFileSync,writeFileSync,existsSync,readdirSync,symlinkSync,lstatSync,unlinkSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {FullSyncEngine,readFullSyncBinding} from './full-sync.mjs';

const ID='018ead50-ab8e-42ee-80f2-b49d558d24e1';
const h=(id=ID)=>({id,version:4,isSeeded:true,parentSession:'session-fictional-parent',origin:'subagent',delegationDepth:1,createdAt:1000});
const config=(dir,extra={})=>({statePath:join(dir,'full.sqlite'),sessionId:ID,activationSeq:0,generation:'synthetic-generation',...extra});
const engine=(dir,extra)=>new FullSyncEngine(config(dir,extra));
function eventsFor(specs=[{}],offset=0,firstTurn=0){
  const events=[];const push=(type,data,extra={})=>{const e={seq:offset+events.length,time:1700000000000+(offset+events.length)*10,type,data,...extra};events.push(e);return e;};
  for(let n=0;n<specs.length;n++){
    const x=specs[n],turn=n+firstTurn;
    push('turn/start',{turn});push('step/start',{turn,step:0});
    push('user/message',{role:'user',source:{kind:x.userKind??'user'},content:x.blocks??[{type:'text',text:x.text??'synthetic question'}]},{surfaceOp:'append'});
    push('request/context',{provider:x.provider??'anthropic',model:x.model??'claude-test'});
    const source={kind:'model',provider:x.provider??'anthropic',model:x.model??'claude-test'};
    push('assistant/message',{turn,step:0,message:{role:'assistant',source,content:[{type:'text',text:x.answer??'synthetic answer'},...(x.tools??[]).map(t=>({type:'tool-call',id:t.id,name:t.name,arguments:t.args}))]}},{surfaceOp:'append'});
    for(const t of x.tools??[]){
      const call=push('tool/call',{turn,step:0,callId:t.id,name:t.name,arguments:t.args});
      push('tool/result',{turn,step:0,message:{role:'tool',source:{kind:'tool',callId:t.id},toolCallId:t.id,content:[{type:'text',text:t.result},...(t.resultBlocks??[])]}},{surfaceOp:'append',sourceEventSeqs:[call.seq]});
    }
    push('step/end',{turn,step:0});
    if(x.secondModel){push('step/start',{turn,step:1});push('request/header',{header:{config:{provider:'google',model:x.secondModel}}});push('assistant/message',{turn,step:1,message:{role:'assistant',source:{kind:'model',provider:'google',model:x.secondModel},content:[{type:'text',text:'second provider answer'}]}},{surfaceOp:'append'});push('step/end',{turn,step:1});}
    if(!x.incomplete)push('turn/end',{turn,reason:{kind:x.reason??'completed'}});
  }
  return events;
}
function fake(options={}){
  const calls=[],rows=[];let serial=0;
  const api=async(op,input,signal)=>{
    calls.push({op,input:structuredClone(input)});await options.before?.(op,input,signal);
    if(op==='memory_add'){
      if(options.memoryFail)throw Error('PRIVATE_fake_failure');
      const ids=input.messages.map(m=>{const id='msg-'+(++serial);rows.push({id,session_id:ID,role:m.role,content:m.content,timestamp:m.recorded_at});return id;});
      if(options.memoryLost){options.memoryLost=false;throw Error('PRIVATE_response_lost');}
      return {accepted_ids:ids,accepted_versions:ids.map(()=> 'v1'),total_count:ids.length};
    }
    if(op==='memory_query'){
      if(options.lookupFail)throw Error('PRIVATE_lookup_failure');
      let matches=rows.filter(r=>Date.parse(r.timestamp)>=Date.parse(input.time_start)&&Date.parse(r.timestamp)<=Date.parse(input.time_end));
      if(options.empty)matches=[];
      return {messages:structuredClone(matches.slice(input.offset,input.offset+input.limit)),total:matches.length};
    }
    if(op==='skill_conversation_add'){
      if(options.skillFail)throw Error('PRIVATE_skill_failure');
      return options.archived?{status:'archived',archived:{task_id:'task-fictional',reason:'tool_calls'}}:{status:'ok'};
    }
    throw Error('UNEXPECTED_OPERATION');
  };
  return {api,calls,rows};
}
const run=(e,events,api,header=h(),signal)=>e.sync({header,events,signal},api);
async function temp(fn){const root=realpathSync(tmpdir()),dir=mkdtempSync(join(root,'memory-full-sync-'));try{return await fn(dir);}finally{const actual=realpathSync(dir);assert.equal(dirname(actual),root);assert.ok(actual.startsWith(root+sep)&&actual.includes('memory-full-sync-'));rmSync(actual,{recursive:true});}}
function inspect(dir,sql){const db=new DatabaseSync(join(dir,'full.sqlite'),{readOnly:true});try{return db.prepare(sql).all();}finally{db.close();}}
const childFlag=process.argv.indexOf('--full-sync-child');
async function childMain(dir,mode){
  const e=engine(dir),events=eventsFor();
  const block=async()=>{writeFileSync(join(dir,'barrier'),JSON.stringify(e.status()));await new Promise(()=>{setInterval(()=>{},60_000);});};
  const api=async(op,input)=>{
    if(op==='memory_add'){
      if(mode==='skill')return {total_count:input.messages.length,accepted_ids:input.messages.map((_,i)=>'msg-child-'+i),accepted_versions:input.messages.map(()=> 'v1')};
      if(mode==='remote')writeFileSync(join(dir,'remote.json'),JSON.stringify(input.messages.map((m,i)=>({id:'msg-child-'+i,session_id:ID,role:m.role,content:m.content,timestamp:m.recorded_at}))));
      await block();
    }
    if(op==='skill_conversation_add'){if(mode==='skill')await block();return {status:'ok'};}
    if(op==='memory_query')return {messages:[],total:0};
  };
  await run(e,events,api);
}
async function crash(dir,mode,fn){
  const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'--full-sync-child',dir,mode],{stdio:'ignore',windowsHide:true});const done=once(child,'exit');let exited=false;child.once('exit',()=>{exited=true;});
  try{const start=Date.now();while(!existsSync(join(dir,'barrier'))){if(exited||Date.now()-start>15_000)assert.fail('child barrier unavailable');await new Promise(ok=>setTimeout(ok,20));}await fn?.();child.kill('SIGKILL');await done;}
  finally{if(!exited){child.kill('SIGKILL');await done;}}
}

if(childFlag!==-1){await childMain(process.argv[childFlag+1],process.argv[childFlag+2]);}else{
  test('readFullSyncBinding restores the first ledger boundary before any Host poll or ingest and keeps persisted ownership',async()=>temp(async dir=>{
    const original={activationSeq:13,firstOwnSeq:6,sourceOwner:'proxy'},e=engine(dir,original);
    assert.equal(e.status().initialized,false);assert.equal(existsSync(join(dir,'legacy.sqlite')),false);
    const read=()=>readFullSyncBinding({statePath:join(dir,'full.sqlite'),sessionId:ID,generation:'synthetic-generation'});
    assert.deepEqual(read(),original);
    const liveSeqAfterRestart=100;
    assert.throws(()=>engine(dir,{activationSeq:liveSeqAfterRestart,firstOwnSeq:6,sourceOwner:'native'}),{code:'BINDING_CONFLICT'});
    const restored=engine(dir,read()),f=fake();
    const result=await run(restored,eventsFor([{}],13,2),f.api);
    assert.equal(result.activationSeq,13);assert.equal(result.nextSeq,20);assert.equal(result.sourceOwner,'proxy');assert.equal(f.calls.length,0);
    assert.deepEqual(read(),original);
  }));
  test('readFullSyncBinding restores native pending on restart instead of resetting to the advanced live session cursor',async()=>temp(async dir=>{
    const original={activationSeq:7,firstOwnSeq:3,sourceOwner:'native'},events=eventsFor([{}],7,1),options={memoryLost:true},f=fake(options);
    assert.equal((await run(engine(dir,original),events,f.api)).status,'unknown');
    const persisted=readFullSyncBinding({statePath:join(dir,'full.sqlite'),sessionId:ID,generation:'synthetic-generation'});
    assert.deepEqual(persisted,original);
    const result=await run(engine(dir,persisted),events,f.api);
    assert.equal(result.confirmed,2);assert.equal(result.pending,false);assert.equal(result.activationSeq,7);
    assert.equal(f.calls.filter(c=>c.op==='memory_add').length,1);assert.equal(f.calls.filter(c=>c.op==='skill_conversation_add').length,1);
  }));
  test('readFullSyncBinding is read-only, returns null only for a missing path, and rejects wrong source/generation or legacy files',async()=>temp(async dir=>{
    const lookup=extra=>readFullSyncBinding({statePath:join(dir,'full.sqlite'),sessionId:ID,generation:'synthetic-generation',...extra});
    assert.equal(lookup(),null);assert.equal(existsSync(join(dir,'full.sqlite')),false);
    engine(dir);const before=readFileSync(join(dir,'full.sqlite')),writers=inspect(dir,'SELECT * FROM writer');
    assert.deepEqual(lookup(),{activationSeq:0,firstOwnSeq:0,sourceOwner:'native'});
    assert.deepEqual(readFileSync(join(dir,'full.sqlite')),before);assert.deepEqual(inspect(dir,'SELECT * FROM writer'),writers);
    assert.throws(()=>lookup({sessionId:'session-another'}),{code:'BINDING_CONFLICT',message:'BINDING_CONFLICT'});
    assert.throws(()=>lookup({generation:'different'}),{code:'BINDING_CONFLICT'});
    const legacy=join(dir,'legacy.sqlite'),db=new DatabaseSync(legacy);db.exec('CREATE TABLE state(singleton INTEGER PRIMARY KEY,payload TEXT)');db.close();
    assert.throws(()=>lookup({statePath:legacy}),{code:'STATE_INVALID'});
    writeFileSync(join(dir,'not-database'),'PRIVATE_CORRUPT_CONTENT');
    assert.throws(()=>lookup({statePath:join(dir,'not-database')}),{code:'STATE_ERROR',message:'STATE_ERROR'});
    mkdirSync(join(dir,'directory'));assert.throws(()=>lookup({statePath:join(dir,'directory')}),{code:'CONFIG_INVALID'});
    for(const options of [null,[],false,{}, {statePath:':memory:',sessionId:ID,generation:'synthetic-generation'}])assert.throws(()=>readFullSyncBinding(options),{code:'CONFIG_INVALID'});
  }));
  test('readFullSyncBinding rejects malformed persisted constructor metadata and never treats it as a new binding',async()=>temp(async dir=>{
    engine(dir);const path=join(dir,'full.sqlite'),db=new DatabaseSync(path),raw=JSON.parse(db.prepare('SELECT payload FROM full_state').get().payload);
    try{
      for(const patch of [{activationSeq:-1},{firstOwnSeq:-1},{firstOwnSeq:1},{sourceOwner:'invalid'},{sessionId:'invalid'},{generation:'bad\n'}]){
        db.prepare('UPDATE full_state SET payload=?').run(JSON.stringify({...raw,config:{...raw.config,...patch}}));
        assert.throws(()=>readFullSyncBinding({statePath:path,sessionId:ID,generation:'synthetic-generation'}),{code:'STATE_INVALID'});
      }
      db.prepare('UPDATE full_state SET payload=?').run('{corrupt');
      assert.throws(()=>readFullSyncBinding({statePath:path,sessionId:ID,generation:'synthetic-generation'}),{code:'STATE_INVALID'});
    }finally{db.close();}
  }));
  test('readFullSyncBinding rejects a symlinked ancestor without opening or claiming its ledger',async()=>temp(async dir=>{
    const target=join(dir,'real'),link=join(dir,'alias');mkdirSync(target);
    const e=engine(target),before=e.status();
    symlinkSync(target,link,process.platform==='win32'?'junction':'dir');
    try{
      assert.equal(lstatSync(link).isSymbolicLink(),true);
      assert.throws(()=>readFullSyncBinding({statePath:join(link,'full.sqlite'),sessionId:ID,generation:'synthetic-generation'}),{code:'CONFIG_INVALID'});
      assert.deepEqual(e.status(),before);
    }finally{assert.equal(realpathSync(link),realpathSync(target));unlinkSync(link);}
  }));
  test('unified memory/skill/knowledge tools and native skill loader never feed recalled content or arguments back into either pipeline',async()=>temp(async dir=>{
    const names=['tencent_memory','tencent_skill','tencent_knowledge','skill'];
    const tools=names.map((name,i)=>({id:'recall-'+i,name,args:'{"query":"RECALL_QUERY_'+i+'"}',result:'RECALL_BODY_'+i}));
    tools.push({id:'normal',name:'read_file',args:'{"path":"safe-file"}',result:'safe tool result'});
    const f=fake(),result=await run(engine(dir),eventsFor([{tools}]),f.api);
    assert.equal(result.status,'idle');assert.equal(result.confirmed,2);
    const wire=JSON.stringify(f.calls);for(let i=0;i<names.length;i++){assert.ok(!wire.includes('RECALL_QUERY_'+i));assert.ok(!wire.includes('RECALL_BODY_'+i));}
    const messages=f.calls.find(x=>x.op==='skill_conversation_add').input.messages;
    assert.deepEqual(messages.map(m=>m.role),['user','assistant','tool_call','tool_result']);
    assert.equal(messages[2].tool_name,'read_file');assert.equal(messages[3].content,'safe tool result');
  }));
  test('native to proxy to native provider routing skips only the proxy-owned completed turn and resumes native ingest',async()=>temp(async dir=>{
    const mapping=['official-proxy-route'],events=eventsFor([{provider:'openai',model:'gpt-test',text:'first native'}, {provider:'official-proxy-route',model:'any-chat',text:'proxy-owned question'}, {provider:'anthropic',model:'claude-test',text:'last native'}]);
    const f=fake(),e=engine(dir,{proxyOwnedProviders:mapping}),result=await run(e,events,f.api);
    assert.equal(result.status,'idle');assert.equal(result.nextSeq,events.length);assert.equal(result.confirmed,4);assert.equal(result.proxySkippedTurns,1);assert.equal(result.sourceOwner,'native');
    assert.equal(inspect(dir,'SELECT * FROM outbox').length,4);
    assert.deepEqual(inspect(dir,'SELECT DISTINCT turn FROM outbox ORDER BY turn').map(x=>x.turn),[0,2]);
    assert.ok(!JSON.stringify(f.calls).includes('proxy-owned question'));
    const binding=readFullSyncBinding({statePath:join(dir,'full.sqlite'),sessionId:ID,generation:'synthetic-generation'});
    assert.deepEqual(binding,{activationSeq:0,firstOwnSeq:0,sourceOwner:'native',proxyOwnedProviders:mapping});
    const count=f.calls.length;assert.equal((await run(engine(dir,binding),events,f.api)).proxySkippedTurns,1);assert.equal(f.calls.length,count);
    assert.notEqual(result.pipelines.memory.state,'succeeded');assert.notEqual(result.pipelines.skill.state,'succeeded');
  }));
  test('mixed-provider ownership uses final committed assistant source, never a trailing request context',async()=>temp(async dir=>{
    const events=eventsFor([{provider:'openai',model:'gpt-first',secondModel:'proxy-final'}, {provider:'google',model:'proxy-first',secondModel:'native-final'}]);
    const secondFinal=events.filter(e=>e.type==='assistant/message'&&e.data.turn===1).at(-1);secondFinal.data.message.source.provider='openai';
    const secondHeader=events.find(e=>e.type==='request/header'&&e.data.header.config.model==='native-final');secondHeader.data.header.config.provider='openai';
    const insertContext=(turn,provider)=>{const at=events.findIndex(e=>e.type==='turn/end'&&e.data.turn===turn);events.splice(at,0,{type:'request/context',data:{provider,model:'only-next-request'}});};
    insertContext(0,'openai');insertContext(1,'google');
    events.forEach((e,i)=>{e.seq=i;e.time=1700000000000+i*10;});
    const f=fake(),result=await run(engine(dir,{proxyOwnedProviders:['google']}),events,f.api);
    assert.equal(result.status,'idle');assert.equal(result.proxySkippedTurns,1);assert.equal(result.confirmed,3);
    assert.deepEqual(inspect(dir,'SELECT DISTINCT turn FROM outbox').map(x=>x.turn),[1]);
    const assistant=f.calls.filter(c=>c.op==='memory_add').flatMap(c=>c.input.messages).filter(m=>m.role==='assistant');
    assert.equal(assistant.length,2);assert.ok(assistant.some(m=>m.content==='second provider answer'));
  }));
  test('proxy-only turns create no outbox, expose skipped count without claiming official completion, and allow native follow-up',async()=>temp(async dir=>{
    const e=engine(dir,{proxyOwnedProviders:['google']}),events=eventsFor([{provider:'google',model:'gemini-proxy'}]),f=fake();
    const result=await run(e,events,f.api);assert.equal(result.proxySkippedTurns,1);assert.equal(result.confirmed,0);assert.equal(result.pending,false);assert.equal(f.calls.length,0);
    assert.equal(inspect(dir,'SELECT * FROM outbox').length,0);for(const stage of Object.values(result.pipelines))assert.notEqual(stage.state,'succeeded');
    const more=eventsFor([{provider:'openai',model:'gpt-test'}],events.length,1),next=await run(e,[...events,...more],f.api);
    assert.equal(next.confirmed,2);assert.equal(next.proxySkippedTurns,1);assert.equal(f.calls.length,2);
    const manual=engine(dir,{statePath:join(dir,'manual.sqlite'),sourceOwner:'proxy',proxyOwnedProviders:['google']}),other=fake();
    assert.equal((await run(manual,[...events,...more],other.api)).sourceOwner,'proxy');assert.equal(other.calls.length,0);
  }));
  test('proxy policy is validated, defensively copied, persisted and cannot reinterpret an existing unknown outbox',async()=>temp(async dir=>{
    for(const proxyOwnedProviders of [null,'google',[null],[''],['bad route'],['a','a'],Array(1),Array.from({length:129},(_,i)=>'route-'+i)])assert.throws(()=>engine(dir,{proxyOwnedProviders}),{code:'CONFIG_INVALID'});
    const mapping=['z-proxy','a-proxy'],e=engine(dir,{proxyOwnedProviders:mapping}),f=fake({memoryFail:true}),events=eventsFor([{provider:'openai',model:'gpt-test'}]);
    mapping.push('openai');assert.equal((await run(e,events,f.api)).status,'unknown');assert.equal(inspect(dir,'SELECT * FROM outbox').length,2);
    const before=inspect(dir,'SELECT * FROM outbox'),state=inspect(dir,'SELECT payload FROM full_state');
    const persisted=readFullSyncBinding({statePath:join(dir,'full.sqlite'),sessionId:ID,generation:'synthetic-generation'});
    assert.deepEqual(persisted.proxyOwnedProviders,['a-proxy','z-proxy']);
    for(const list of [[],['openai'],['a-proxy','z-proxy','openai']])assert.throws(()=>engine(dir,{proxyOwnedProviders:list}),{code:'BINDING_CONFLICT'});
    assert.deepEqual(inspect(dir,'SELECT * FROM outbox'),before);assert.deepEqual(inspect(dir,'SELECT payload FROM full_state'),state);
    const restarted=engine(dir,{proxyOwnedProviders:['a-proxy','z-proxy']});assert.equal((await run(restarted,events,f.api)).status,'unknown');
    assert.equal(f.calls.filter(c=>c.op==='memory_add').length,1);
  }));
  test('default empty proxy mapping retains existing three-field helper and config compatibility',async()=>temp(async dir=>{
    const e=engine(dir),before=inspect(dir,'SELECT payload FROM full_state');
    assert.deepEqual(readFullSyncBinding({statePath:join(dir,'full.sqlite'),sessionId:ID,generation:'synthetic-generation'}),{activationSeq:0,firstOwnSeq:0,sourceOwner:'native'});
    engine(dir,{proxyOwnedProviders:[]});assert.deepEqual(inspect(dir,'SELECT payload FROM full_state'),before);
    assert.equal(Object.hasOwn(JSON.parse(before[0].payload).config,'proxyOwnedProviders'),false);
    const other=engine(dir,{statePath:join(dir,'no-brand-blacklist.sqlite')}),f=fake();
    assert.equal((await run(other,eventsFor([{provider:'deepseek-official',model:'deepseek-test'}]),f.api)).confirmed,2);
  }));
  test('official plaintext Memory + Skill ingest retains source timestamps and truthful queued extraction states',async()=>temp(async dir=>{
    const e=engine(dir),f=fake({archived:true}),events=eventsFor();
    const result=await run(e,events,f.api);assert.equal(result.status,'idle');assert.equal(result.confirmed,2);
    assert.equal(result.pipelines.raw.state,'succeeded');assert.equal(result.pipelines.memory.state,'queued');assert.equal(result.pipelines.skill.state,'queued');
    assert.deepEqual(f.calls.map(c=>c.op),['memory_add','skill_conversation_add']);
    const m=f.calls[0].input;assert.deepEqual(Object.keys(m),['messages']);assert.equal(m.messages[0].content,'synthetic question');assert.equal(m.messages[0].timestamp,new Date(events[2].time).toISOString());assert.equal(m.messages[0].recorded_at,m.messages[0].timestamp);
    assert.ok(!JSON.stringify(f.calls).includes('gpt-memory-v1:'));
    assert.deepEqual(f.calls[1].input.messages.map(m=>m.role),['user','assistant']);
    await e.close();
  }));
  test('actual tool-call blocks plus tool/call and append source references retain one safe call/result pair',async()=>temp(async dir=>{
    const tools=[{id:'call-one',name:'read_file',args:'{"path":"fictional.txt"}',result:'fictional file output',resultBlocks:[{type:'reasoning',text:'hidden reasoning'},{type:'file',attachment:{name:'hidden'}}]}];
    const events=eventsFor([{tools}]),e=engine(dir),f=fake();
    const result=await run(e,events,f.api);assert.equal(result.confirmed,2);assert.equal(result.skippedTurns,0);
    const messages=f.calls.find(c=>c.op==='skill_conversation_add').input.messages;
    assert.deepEqual(messages.map(x=>x.role),['user','assistant','tool_call','tool_result']);
    assert.equal(messages[2].content,tools[0].args);assert.equal(messages[2].tool_call_id,'call-one');assert.equal(messages[3].tool_name,'read_file');assert.equal(messages[3].content,'fictional file output');
    assert.ok(!JSON.stringify(f.calls).includes('hidden'));
  }));
  test('redacts secret-shaped tool arguments/results while excluding recall, system, derived messages and attachments',async()=>temp(async dir=>{
    const tools=[{id:'safe-call',name:'http_request',args:'{"api_key":"FAKE_API_VALUE","path":"/synthetic"}',result:'Bearer FAKE_BEARER_VALUE password=FAKE_PASSWORD_VALUE\n-----BEGIN PRIVATE KEY-----\nFAKE_PEM\n-----END PRIVATE KEY-----'},
      {id:'recall-call',name:'tencent_memory_search',args:'{"query":"fictional"}',result:'RECALL_NOT_REINGESTED'}];
    const events=eventsFor([{tools}]);events.splice(3,0,{type:'system/message',data:{message:{role:'system',content:[{type:'text',text:'SYSTEM_NOT_REINGESTED'}]}},surfaceOp:{op:'replace',startSeq:0,endSeq:1},sourceEventSeqs:[0]},
      {type:'user/message',data:{role:'user',source:{kind:'user'},content:[{type:'text',text:'DERIVED_NOT_REINGESTED'}]},surfaceOp:'append',sourceEventSeqs:[2]});
    events.forEach((e,i)=>{e.seq=i;e.time=1700000000000+i*10;});
    // Update tool-result refs after inserting source events.
    for(const e of events.filter(x=>x.type==='tool/result'))e.sourceEventSeqs=[events.find(x=>x.type==='tool/call'&&x.data.callId===e.data.message.toolCallId).seq];
    const e=engine(dir),f=fake();const result=await run(e,events,f.api);assert.equal(result.status,'idle');assert.ok(result.redactedMessages>=2);
    const wire=JSON.stringify(f.calls);for(const secret of ['FAKE_API_VALUE','FAKE_BEARER_VALUE','FAKE_PASSWORD_VALUE','FAKE_PEM','RECALL_NOT_REINGESTED','SYSTEM_NOT_REINGESTED','DERIVED_NOT_REINGESTED'])assert.ok(!wire.includes(secret),secret);
    assert.ok(wire.includes('REDACTED'));
    assert.equal(f.calls.find(c=>c.op==='skill_conversation_add').input.messages.filter(m=>m.role==='tool_call').length,1);
    for(const file of readdirSync(dir).filter(x=>x.startsWith('full.sqlite')))assert.ok(!readFileSync(join(dir,file)).includes(Buffer.from('FAKE_API_VALUE')));
  }));
  test('native committed provider/model changes are archived, explicit proxy ownership advances only the cursor',async()=>temp(async dir=>{
    const events=eventsFor([{provider:'deepseek-official',model:'deepseek-chat',secondModel:'gemini-test'}]),f=fake(),e=engine(dir);
    assert.equal((await run(e,events,f.api)).confirmed,3);assert.equal(f.calls.length,2);
    const proxy=engine(dir,{statePath:join(dir,'proxy.sqlite'),sourceOwner:'proxy'}),p=fake();
    const result=await run(proxy,events,p.api);assert.equal(result.nextSeq,events.length);assert.equal(result.confirmed,0);assert.equal(p.calls.length,0);
    assert.equal(result.pipelines.raw.state,'not-enabled');assert.equal(result.pipelines.memory.state,'not-enabled');assert.equal(result.pipelines.skill.state,'not-enabled');
  }));
  test('nonzero activation respects first own offset, partial old turn and future incomplete/failed turns',async()=>temp(async dir=>{
    const events=eventsFor([{text:'parent inherited'},{text:'already open own'},{text:'future own'},{reason:'error'},{incomplete:true}]);
    const e=engine(dir,{activationSeq:11,firstOwnSeq:9}),f=fake();
    assert.equal((await run(e,events,f.api)).code,'SOURCE_INVALID');assert.equal(f.calls.length,0);
    const sliced=events.slice(11),result=await run(e,sliced,f.api);assert.equal(result.status,'incomplete');assert.equal(result.confirmed,2);
    assert.equal(f.calls[0].input.messages[0].content,'future own');assert.equal(result.skippedTurns,1);
    assert.throws(()=>engine(dir,{activationSeq:8,firstOwnSeq:9}),{code:'CONFIG_INVALID'});
  }));
  test('large escaped Unicode text is split at 8192 chars without losing any characters',async()=>temp(async dir=>{
    const text=('中😀\\\n\t"').repeat(10_000)+'\ud800',e=engine(dir),f=fake();
    const result=await run(e,eventsFor([{text}]),f.api);assert.equal(result.status,'idle');
    const memory=f.calls.filter(c=>c.op==='memory_add').flatMap(c=>c.input.messages).filter(m=>m.role==='user');
    assert.equal(memory.map(m=>m.content).join(''),text);assert.ok(memory.every(m=>m.content.length<=8192));
    assert.ok(memory.slice(0,-1).every(m=>!/[\uD800-\uDBFF]$/.test(m.content)));
    assert.equal(f.calls.find(c=>c.op==='skill_conversation_add').input.messages[0].content,text);
  }));
  test('Memory uses official <=100 batches and Skill <=500 chunks strictly in order with no replay',async()=>temp(async dir=>{
    const specs=Array.from({length:251},(_,i)=>({text:'synthetic '+i})),events=eventsFor(specs),e=engine(dir),f=fake();
    const result=await run(e,events,f.api);assert.equal(result.confirmed,502);assert.equal(result.status,'idle');
    assert.ok(f.calls.filter(c=>c.op==='memory_add').every(c=>c.input.messages.length<=100));assert.ok(f.calls.filter(c=>c.op==='skill_conversation_add').every(c=>c.input.messages.length<=500));
    const count=f.calls.length;assert.equal((await run(engine(dir),events,f.api)).confirmed,502);assert.equal(f.calls.length,count);
  }));
  test('Memory success is never reposted when Skill is unknown, and Skill has no blind retry or fake lookup',async()=>temp(async dir=>{
    const options={skillFail:true},f=fake(options),e=engine(dir),events=eventsFor();
    const first=await run(e,events,f.api);assert.equal(first.confirmed,2);assert.equal(first.status,'unknown');assert.equal(first.pipelines.raw.state,'succeeded');assert.equal(first.pipelines.skill.state,'failed');
    options.skillFail=false;const before=f.calls.length;
    const second=await run(engine(dir),events,f.api);assert.equal(second.code,'SKILL_UNKNOWN');assert.equal(f.calls.length,before);
    const next=[...events,...eventsFor([{}],events.length,1)];assert.equal((await run(engine(dir),next,f.api)).confirmed,4);
    assert.equal(f.calls.filter(c=>c.op==='skill_conversation_add').length,1);assert.equal(f.calls.filter(c=>c.op==='memory_add').length,2);
  }));
  test('Memory unknown does not block independent Skill ingest and empty lookup never resends',async()=>temp(async dir=>{
    const options={memoryFail:true},f=fake(options),events=eventsFor();
    const first=await run(engine(dir),events,f.api);assert.equal(first.status,'unknown');assert.equal(first.confirmed,0);assert.equal(first.pipelines.skill.accepted,2);
    options.memoryFail=false;
    for(let n=0;n<3;n++)assert.equal((await run(engine(dir),events,f.api)).status,'unknown');
    assert.equal(f.calls.filter(c=>c.op==='memory_add').length,1);assert.equal(f.calls.filter(c=>c.op==='skill_conversation_add').length,1);
  }));
  test('a lost Memory response is reconciled by exact role/content/source timestamp without repeating either pipeline',async()=>temp(async dir=>{
    const options={memoryLost:true},f=fake(options),events=eventsFor();
    assert.equal((await run(engine(dir),events,f.api)).status,'unknown');assert.equal(f.rows.length,2);
    const result=await run(engine(dir),events,f.api);assert.equal(result.status,'idle');assert.equal(result.confirmed,2);assert.equal(result.pending,false);
    assert.equal(f.calls.filter(c=>c.op==='memory_add').length,1);assert.equal(f.calls.filter(c=>c.op==='skill_conversation_add').length,1);assert.equal(f.calls.filter(c=>c.op==='memory_query').length,1);
  }));
  test('ambiguous duplicate remote matches cannot confirm unknown Memory',async()=>temp(async dir=>{
    const f=fake({memoryLost:true}),events=eventsFor();await run(engine(dir),events,f.api);
    f.rows.push({...f.rows[0],id:'msg-duplicate'});
    const result=await run(engine(dir),events,f.api);assert.equal(result.code,'LOOKUP_CONFLICT');assert.equal(result.confirmed,0);assert.equal(result.pending,true);
    assert.equal(f.calls.filter(c=>c.op==='memory_add').length,1);
  }));
  test('already claimed remote IDs cannot satisfy a later unknown operation',async()=>temp(async dir=>{
    const f=fake(),first=eventsFor(),e=engine(dir);await run(e,first,f.api);
    const next=eventsFor([{}],first.length,1);next[2].time=first[2].time;next[4].time=first[4].time;
    const options={memoryFail:true};const combined=async(op,input,signal)=>op==='memory_add'?Promise.reject(Error('fake')):f.api(op,input,signal);
    assert.equal((await run(e,[...first,...next],combined)).status,'unknown');
    const result=await run(engine(dir),[...first,...next],f.api);assert.equal(result.confirmed,2);assert.equal(result.status,'unknown');
    assert.equal(inspect(dir,'SELECT id FROM claimed').length,2);
  }));
  test('source header, postactivation prefix, config generation and session identity cannot silently change',async()=>temp(async dir=>{
    const e=engine(dir),f=fake(),events=eventsFor();await run(e,events,f.api);
    assert.throws(()=>engine(dir,{generation:'different'}),{code:'BINDING_CONFLICT'});
    assert.throws(()=>engine(dir,{sourceOwner:'proxy'}),{code:'BINDING_CONFLICT'});
    const changed=structuredClone(events);changed[2].data.content[0].text='tampered';
    assert.equal((await run(e,changed,f.api)).code,'SOURCE_CHANGED');assert.equal((await run(e,events.slice(0,-1),f.api)).code,'SOURCE_CHANGED');
    assert.equal((await run(e,events,f.api,{...h(),createdAt:1001})).code,'SOURCE_CHANGED');
    assert.equal(f.calls.filter(c=>c.op==='memory_add').length,1);
    assert.ok(!JSON.stringify(e.status()).includes('synthetic question'));
    assert.equal(inspect(dir,'SELECT * FROM writer').length,0);
  }));
  test('outbox persists only hashes, exact coordinates, model metadata and accepted IDs; legacy tables are never migrated',async()=>temp(async dir=>{
    const e=engine(dir),f=fake(),events=eventsFor();await run(e,events,f.api);
    const rows=inspect(dir,'SELECT * FROM outbox ORDER BY pipeline');
    assert.equal(rows.length,2);
    const meta=JSON.parse(rows.find(r=>r.pipeline==='memory').metadata);
    assert.deepEqual(meta.sources.map(s=>[s.seq,s.part,s.role]),[[2,0,'user'],[4,0,'assistant']]);
    assert.ok(meta.sources.every(s=>/^[a-f0-9]{64}$/.test(s.hash)));assert.deepEqual(meta.models,[['anthropic','claude-test'],['anthropic','claude-test']]);
    assert.ok(!JSON.stringify(rows).includes('synthetic question'));
    const path=join(dir,'legacy.sqlite'),db=new DatabaseSync(path);db.exec('CREATE TABLE state(singleton INTEGER PRIMARY KEY,payload TEXT NOT NULL) STRICT');db.prepare('INSERT INTO state VALUES(1,?)').run('legacy-preserved');db.close();
    assert.throws(()=>engine(dir,{statePath:path}),{code:'BINDING_CONFLICT'});
    const check=new DatabaseSync(path,{readOnly:true});try{assert.equal(check.prepare('SELECT payload FROM state').get().payload,'legacy-preserved');assert.equal(check.prepare("SELECT name FROM sqlite_master WHERE name='full_state'").get(),undefined);}finally{check.close();}
  }));
  test('SQLite writer claims exclude another instance across await, but no write transaction spans that await',async()=>temp(async dir=>{
    let entered,release;const reached=new Promise(ok=>entered=ok),hold=new Promise(ok=>release=ok);let blocked=false;
    const f=fake({before:async(op)=>{if(op==='memory_add'&&!blocked){blocked=true;entered();await hold;}}}),e=engine(dir),events=eventsFor();
    const work=run(e,events,f.api);await reached;
    try{
      const second=engine(dir);assert.equal((await run(second,events,f.api)).code,'BUSY');
      const db=new DatabaseSync(join(dir,'full.sqlite'));db.exec('BEGIN IMMEDIATE');db.exec('ROLLBACK');db.close();
      assert.equal(e.status().pending,true);
    }finally{release();await work;}
    assert.equal(e.status().confirmed,2);
  }));
  test('abort and close leave durable pending, drain active work and stop future writes',async()=>temp(async dir=>{
    const ctl=new AbortController();let entered;const reached=new Promise(ok=>entered=ok),e=engine(dir),events=eventsFor();
    const api=async()=>{entered();await new Promise(()=>{});};
    const work=run(e,events,api,h(),ctl.signal);await reached;ctl.abort('PRIVATE');
    const result=await work;assert.equal(result.code,'ABORTED');assert.equal(e.status().pending,true);assert.equal(inspect(dir,'SELECT * FROM writer').length,0);
    await e.close();assert.equal((await run(e,events,fake().api)).code,'CLOSED');
  }));
  test('one large completed turn uses actual Memory 100-message and Skill 500-message chunks in source order',async()=>temp(async dir=>{
    const text='x'.repeat(8192*205),tools=Array.from({length:251},(_,i)=>({id:'call-'+i,name:'fake_tool',args:'{"index":'+i+'}',result:'synthetic output '+i}));
    const e=engine(dir),f=fake(),result=await run(e,eventsFor([{text,tools}]),f.api);
    assert.equal(result.status,'idle');assert.equal(result.confirmed,206);
    const memory=f.calls.filter(c=>c.op==='memory_add'),skill=f.calls.filter(c=>c.op==='skill_conversation_add');
    assert.deepEqual(memory.map(c=>c.input.messages.length),[100,100,6]);assert.deepEqual(skill.map(c=>c.input.messages.length),[500,4]);
    assert.equal(memory.flatMap(c=>c.input.messages).filter(m=>m.role==='user').map(m=>m.content).join(''),text);
    assert.deepEqual(skill.flatMap(c=>c.input.messages).filter(m=>m.role==='tool_call').map(m=>m.tool_call_id),tools.map(t=>t.id));
  }));
  test('future compaction does not retract prior raw memory or block later original turns',async()=>temp(async dir=>{
    const e=engine(dir),f=fake(),events=eventsFor();await run(e,events,f.api);
    const compact={seq:events.length,time:1700000100000,type:'system/message',data:{message:{role:'system',content:[{type:'text',text:'DERIVED_COMPACTION_NOT_SENT'}]}},surfaceOp:{op:'replace',startSeq:0,endSeq:events.length-1},sourceEventSeqs:[2,4]};
    const more=eventsFor([{}],events.length+1,1),result=await run(e,[...events,compact,...more],f.api);
    assert.equal(result.status,'idle');assert.equal(result.confirmed,4);assert.ok(!JSON.stringify(f.calls).includes('DERIVED_COMPACTION_NOT_SENT'));
  }));
  test('native upstream call IDs with |fc preserve call/result identity and restart without duplicate ingest',async()=>temp(async dir=>{
    const id='call_7f7d3aac339f47afa9a8fb7b2d441908|fc';
    const events=eventsFor([{tools:[{id,name:'read',args:'{"file_path":"fictional.txt"}',result:'synthetic resource'}]}]);
    const f=fake(),first=engine(dir);const r=await run(first,events,f.api);
    assert.equal(r.status,'idle');assert.equal(r.confirmed,2);
    const messages=f.calls.find(c=>c.op==='skill_conversation_add').input.messages;
    assert.deepEqual(messages.filter(m=>m.role==='tool_call'||m.role==='tool_result').map(m=>m.tool_call_id),[id,id]);
    await first.close();const before=f.calls.length,second=engine(dir);
    assert.equal((await run(second,events,f.api)).status,'idle');assert.equal(f.calls.length,before);await second.close();
  }));
  test('a successful same-step model retry archives only the final committed message; misplaced attempts fail closed',async()=>temp(async dir=>{
    const e=engine(dir),f=fake(),events=eventsFor();
    events.splice(4,0,{seq:4,time:events[3].time+1,type:'assistant/attempt',data:{turn:0,step:0,stream:[]}});
    events.forEach((event,seq)=>event.seq=seq);
    const result=await run(e,events,f.api);assert.equal(result.status,'idle');assert.equal(result.confirmed,2);
    assert.deepEqual(f.calls.find(c=>c.op==='memory_add').input.messages.map(m=>m.content),['synthetic question','synthetic answer']);
    await e.close();const dir2=join(dir,'misplaced');mkdirSync(dir2);const wrong=structuredClone(events);wrong[4].data.step=7;
    const failed=fake();assert.equal((await run(engine(dir2),wrong,failed.api)).code,'SOURCE_INVALID');assert.equal(failed.calls.length,0);
    const dir3=join(dir,'name');mkdirSync(dir3);const badName=eventsFor([{tools:[{id:'call|fc',name:'read|unexpected',args:'{}',result:'x'}]}]);
    const failedName=fake();assert.equal((await run(engine(dir3),badName,failedName.api)).code,'SOURCE_INVALID');assert.equal(failedName.calls.length,0);
  }));
  test('diagnostic-only undefined keys and object tool arguments never enter either ingest pipeline',async()=>temp(async dir=>{
    const e=engine(dir),f=fake();const undefinedKey=eventsFor();undefinedKey[0].surfaceOp=undefined;
    assert.equal((await run(e,undefinedKey,f.api)).code,'SOURCE_INVALID');
    const objectArgs=eventsFor([{tools:[{id:'call|fc',name:'read',args:{file_path:'synthetic'},result:'x'}]}]);
    assert.equal((await run(e,objectArgs,f.api)).code,'SOURCE_INVALID');assert.equal(f.calls.length,0);
  }));
  test('invalid arguments, source refs and counters return fixed errors without transport calls',async()=>temp(async dir=>{
    for(const input of [null,[],false])assert.throws(()=>new FullSyncEngine(input),{code:'CONFIG_INVALID'});
    for(const extra of [{activationSeq:-1},{firstOwnSeq:-1},{generation:'bad\n'},{sessionId:'bad'},{sourceOwner:'anything'}])assert.throws(()=>engine(dir,extra),{code:'CONFIG_INVALID'});
    const e=engine(dir),f=fake();assert.equal((await e.sync(null,f.api)).code,'CONFIG_INVALID');
    assert.equal((await run(e,eventsFor(),f.api,h(),{})).code,'SIGNAL_INVALID');
    const events=eventsFor();events[4].sourceEventSeqs=[-1];assert.equal((await run(e,events,f.api)).code,'SOURCE_INVALID');
    const bad=eventsFor();bad[0].time=-1;assert.equal((await run(e,bad,f.api)).code,'SOURCE_INVALID');assert.equal(f.calls.length,0);
  }));
  for(const mode of ['pending','remote','skill'])test('real process death '+mode+' releases only dead-owner claim and restarts lookup-only',async()=>temp(async dir=>{
    await crash(dir,mode,async()=>{const e=engine(dir),f=fake();assert.equal((await run(e,eventsFor(),f.api)).code,'BUSY');assert.equal(f.calls.length,0);});
    const f=fake();if(mode==='remote')f.rows.push(...JSON.parse(readFileSync(join(dir,'remote.json'),'utf8')));
    const e=engine(dir),result=await run(e,eventsFor(),f.api);
    assert.equal(f.calls.filter(c=>c.op==='memory_add').length,0);
    assert.equal(result.confirmed,mode==='pending'?0:2);assert.equal(result.status,mode==='remote'?'idle':'unknown');
    assert.equal(f.calls.filter(c=>c.op==='skill_conversation_add').length,mode==='skill'?0:1);
  }));
}
