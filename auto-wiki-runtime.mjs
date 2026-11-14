// Host-only coordinator: resolves an enabled local binding into fixed project
// scope, then delegates persistence and all official calls to dedicated modules.
import {join} from 'node:path';
import {createAutoWiki} from './auto-wiki.mjs';
import {createAutoWikiTransport} from './auto-wiki-transport.mjs';
import {createAutoWikiScheduler} from './auto-wiki-scheduler.mjs';
const fail=code=>Object.assign(new Error(code),{code});
export function createAutoWikiRuntime({store,backend,fetch,intervalMs=60*1000}={}){
 if(!store?.dir||typeof store.getBindings!=='function')throw fail('INVALID_CONFIG');
 const host=createAutoWikiTransport({store,backend,fetch}),engines=new Map(),errors=new Map(),lastStates=new Map();
 const projectKey=b=>JSON.stringify([b.teamId,b.agentId,b.userId]);
 function engineFor(b){
  const key=projectKey(b),identity=b.id+':'+b.generation;let current=engines.get(key);
  if(current&&current.identity!==identity){current.engine.close();engines.delete(key);current=null;}
  if(current)return current.engine;
  const t=host.bind(b.id,b.generation),scope=Object.freeze({teamId:b.teamId,agentId:b.agentId,userId:b.userId});
  const readSources=async given=>{
   if(JSON.stringify(given)!==JSON.stringify(scope))throw fail('SCOPE_INVALID');
   const profile=await t.coreRead(),list=await t.scenarioList();
   if(!Array.isArray(list?.entries)||!Number.isSafeInteger(list.total)||list.total!==list.entries.length||list.total>99)throw fail('SOURCE_INVALID');
   if(typeof profile?.content!=='string')throw fail('SOURCE_INVALID');
   const rows=[];if(profile.content.trim())rows.push({scope,level:'L3',id:'core.md',content:profile.content});
   const markers=[];
   for(const entry of list.entries){
    if(entry?.team_id!==scope.teamId||entry.agent_id!==scope.agentId||typeof entry.path!=='string'||typeof entry.updated_at!=='string')throw fail('SOURCE_INVALID');
    const scene=await t.scenarioRead(entry.path);
    if(scene?.path!==entry.path||scene.team_id!==scope.teamId||scene.agent_id!==scope.agentId||scene.updated_at!==entry.updated_at||typeof scene.content!=='string')throw fail('SOURCE_CHANGED');
    markers.push([entry.path,entry.updated_at]);rows.push({scope,level:'L2',id:entry.path,content:scene.content});
   }
   const verify=await t.scenarioList(),profileAgain=await t.coreRead();
   if(!Array.isArray(verify?.entries)||verify.total!==markers.length||JSON.stringify(verify.entries.map(x=>[x.path,x.updated_at]))!==JSON.stringify(markers)||profileAgain?.content!==profile.content)throw fail('SOURCE_CHANGED');
   return rows;
  };
  const call=(operation,body)=>{
   switch(operation){
    case 'wiki/create':if(body.team_id!==scope.teamId)throw fail('SCOPE_INVALID');return t.create(body.name);
    case 'asset/get':return t.assetGet(body.asset_id);
    case 'asset/update':if(body.visibility!=='private')throw fail('SCOPE_INVALID');return t.ensurePrivate(body.asset_id);
    case 'allocate':if(body.team_id!==scope.teamId||body.agent_id!==scope.agentId)throw fail('SCOPE_INVALID');return t.allocate(body.knowledge_id);
    case 'wiki/get':return t.get(body.wiki_id);
    case 'wiki/raw/ls':return t.rawList(body.wiki_id);
    case 'wiki/raw/read':return t.rawRead(body.wiki_id,body.filenames);
    case 'wiki/raw/write':if(body.team_id!==scope.teamId)throw fail('SCOPE_INVALID');return t.rawWrite(body.wiki_id,body.files);
    case 'wiki/ingest':return t.ingest(body.wiki_id);
    default:throw fail('INVALID_OPERATION');
   }
  };
  const engine=createAutoWiki({dbPath:join(store.dir,'auto-wiki.sqlite'),scope,transport:{readSources,call}});
  engines.set(key,{identity,engine,bindingId:b.id});return engine;
 }
 const scheduler=createAutoWikiScheduler({getBindings:store.getBindings,intervalMs,runProject:async b=>{const key=projectKey(b);const state=await engineFor(b).run();errors.delete(key);lastStates.set(key,state.state);return state;},onError:e=>{const b=store.getBindings().find(x=>x.id===e.bindingId);if(b)errors.set(projectKey(b),e.code);}});
 return Object.freeze({start:()=>scheduler.start(),tick:()=>scheduler.tick(),status:()=>[...engines].flatMap(([key,v])=>{const s=v.engine.status();return store.getBindings().filter(b=>b.enabled===true&&projectKey(b)===key).map(b=>({bindingId:b.id,wikiId:s.wikiId,state:errors.get(key)?'attention':lastStates.get(key)??s.state,error:errors.get(key)??null}));}),async close(){await scheduler.close();for(const v of engines.values())v.engine.close();engines.clear();}});
}
