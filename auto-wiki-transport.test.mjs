import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAutoWikiTransport } from './auto-wiki-transport.mjs';

function fixture() {
  const state = { binding:{ id:'bind-1', generation:'gen', enabled:true, teamId:'team', agentId:'agent', userId:'user', sessionId:'session-1' }, settings:{ coreURL:'http://127.0.0.1:8420', panelURL:'http://127.0.0.1:8125', userKey:'secret-key-value' }, visibility:'team', owner:'user', calls:[], hook:null, busy:false };
  const store = { getBindings:()=>[state.binding], getSettings:()=>state.settings };
  const backend = { bridgeOfficial:async input => ({ operation:input.operation, input:input.input }) };
  const fetch = async (url, options) => {
    const path = new URL(url).pathname, body = JSON.parse(options.body); state.calls.push({ path, body, headers:options.headers });
    if (state.hook) { const result = await state.hook(path, body); if (result) return result; }
    let data = {};
    if (path.endsWith('/auth/verify')) data = { valid:true, user:{ user_id:'user' } };
    else if (path.endsWith('/team-member/list')) data = {total:1,items:[{user_id:'user',status:'active'}]};
    else if (path.endsWith('/agent/get')) data = { agent_id:'agent', team_id:'team', owner_user_id:'user', status:'active' };
    else if (path.endsWith('/asset/get')) data = { asset_id:body.asset_id, team_id:'team', owner_user_id:state.owner, asset_type:'llm_wiki', status:'draft', visibility:state.visibility };
    else if (path.endsWith('/asset/update')) state.visibility = body.visibility;
    else if (path.endsWith('/wiki/create')) data = { wiki_id:'wiki-1',team_id:'team',name:body.name,owner_user_id:'user' };
    else if (path.endsWith('/wiki/list')) data = { items:[{ wiki_id:'wiki-1' }] };
    else if (path.endsWith('/wiki/ingest') && state.busy) return Response.json({ code:409 }, { status:409 });
    return Response.json({ code:0, data });
  };
  const make = (ms = 50) => createAutoWikiTransport({ store, backend, fetch, timeoutMs:ms }).bind('bind-1','gen');
  return { state, make, store, backend, fetch };
}
const rejects = (promise, code) => assert.rejects(promise, e => e.code === code && !e.message.includes('secret-key-value'));

test('shared team is rejected before create or upload', async () => {
  const {state,make}=fixture(),t=make();state.visibility='private';
  state.hook=async path=>path.endsWith('/team-member/list')?Response.json({code:0,data:{total:2,items:[{user_id:'user',status:'active'},{user_id:'other',status:'active'}]}}):null;
  await rejects(t.create('Example'),'TEAM_SHARED_UNSAFE');await rejects(t.rawWrite('wiki-1',[{filename:'a.md',content:'source',encoding:'utf8'}]),'TEAM_SHARED_UNSAFE');
  assert.equal(state.calls.some(x=>x.path.endsWith('/wiki/create')||x.path.endsWith('/raw/write')),false);
});
test('create verifies private before writing and fixes tenant', async () => {
  const {state, make} = fixture(), t = make();
  await t.create('Example'); await t.rawWrite('wiki-1',[{filename:'a.md',content:'source',encoding:'utf8'}]);
  const calls = state.calls, write = calls.findIndex(x => x.path.endsWith('/raw/write'));
  assert.ok(calls.findIndex(x => x.path.endsWith('/asset/update')) < write);
  assert.ok(calls.slice(0,write).filter(x => x.path.endsWith('/asset/get')).length >= 2);
  assert.deepEqual(calls[write].body,{team_id:'team',wiki_id:'wiki-1',files:[{filename:'a.md',content:'source',encoding:'utf8'}]});
  assert.ok(calls.filter(x => x.path.endsWith('/wiki/create')).every(x => !JSON.stringify(x.body).includes('source')));
});
test('public or foreign metadata rejects before content is sent', async () => {
  const {state, make} = fixture(), t = make();
  await rejects(t.rawWrite('wiki-1',[{filename:'a',content:'source',encoding:'utf8'}]),'FORBIDDEN');
  state.visibility='private'; state.owner='other'; await rejects(t.rawWrite('wiki-1',[{filename:'a',content:'source',encoding:'utf8'}]),'FORBIDDEN');
  assert.equal(state.calls.some(x => x.path.endsWith('/raw/write')),false);
});
test('identity, project, generation and revocation are enforced', async () => {
  const {state, make} = fixture(), t=make(); state.hook=async path => path.endsWith('/auth/verify') ? Response.json({code:0,data:{valid:true,user:{user_id:'other'}}}) : null;
  await rejects(t.coreRead(),'AUTH_FAILED'); state.hook=null; state.binding.agentId='other'; await rejects(t.coreRead(),'BINDING_REVOKED');
  state.binding.agentId='agent'; state.hook=async path => { if(path.endsWith('/asset/get')) state.binding.enabled=false; };
  await rejects(t.get('wiki-1'),'BINDING_REVOKED'); assert.equal(state.calls.some(x=>x.path.endsWith('/wiki/get')),false);
});
test('busy rejects without retries; no arbitrary URLs', async () => {
  const {state, make} = fixture(); state.visibility='private'; state.busy=true; const t=make();
  await rejects(t.ingest('wiki-1'),'INGEST_BUSY'); const calls=state.calls.filter(x=>x.path.endsWith('/wiki/ingest')); assert.equal(calls.length,1); assert.equal(calls[0].body.on_busy,undefined);
  assert.throws(()=>t.scenarioRead('https://bad/a'), {code:'INVALID_INPUT'});
  await rejects(t.get('https://bad'),'INVALID_INPUT');
});
test('timeout, upstream errors and returned keys are suppressed', async () => {
  const {state, make} = fixture(), t=make(10); state.hook=async path => path.endsWith('/auth/verify') ? new Promise(()=>{}) : null;
  await rejects(t.coreRead(),'TIMEOUT');
  state.hook=async path => path.endsWith('/auth/verify') ? Response.json({code:500,message:'secret-key-value'}) : null;
  await rejects(t.coreRead(),'INVALID_RESPONSE');
  state.hook=async path => path.endsWith('/auth/verify') ? Response.json({code:2,message:'bad'}) : null;
  await rejects(t.coreRead(),'UPSTREAM_ERROR');
});
test('bridge scoped L2/L3 and detects credentials in output', async () => {
  const f=fixture(), t=f.make(); assert.equal((await t.coreRead()).operation,'core_read'); assert.equal((await t.scenarioList()).operation,'scenario_ls'); assert.equal((await t.scenarioRead('a/b')).operation,'scenario_read');
  f.backend.bridgeOfficial=async()=>({content:'secret-key-value'}); await rejects(t.coreRead(),'INVALID_RESPONSE');
  f.state.visibility='private'; await rejects(t.rawWrite('wiki-1',[{filename:'a',content:'secret-key-value',encoding:'utf8'}]),'INVALID_INPUT');
  assert.equal(f.state.calls.some(x=>x.path.endsWith('/raw/write')),false);
});
test('private operations list get read allocate and configuration', async () => {
  const {state,make}=fixture(), t=make(); await t.ensurePrivate('wiki-1'); assert.equal((await t.list()).total,1);
  await t.get('wiki-1'); await t.rawList('wiki-1'); await t.rawRead('wiki-1',['a.md']); await t.allocate('wiki-1');
  const a=state.calls.find(x=>x.path.endsWith('/allocate')); assert.deepEqual(a.body,{team_id:'team',knowledge_id:'wiki-1',agent_id:'agent'});
});
