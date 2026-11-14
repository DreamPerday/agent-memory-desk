import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createAutoWikiRuntime} from './auto-wiki-runtime.mjs';
test('complete project run uses authorized sources and schedules once across members',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'wiki-runtime-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const binding={id:'bind-1',generation:'g',enabled:true,teamId:'team',agentId:'agent',userId:'user',sessionId:'session-1'};
 const store={dir,getBindings:()=>[binding,{...binding,id:'child',parentBindingId:'bind-1'}],getSettings:()=>({coreURL:'http://127.0.0.1:8420',panelURL:'http://127.0.0.1:8125',userKey:'secret-test-value'})};
 const backend={bridgeOfficial:async({operation,input})=>{if(operation==='core_read')return {content:'项目画像'};if(operation==='scenario_ls')return {entries:[{path:'中文场景.md',team_id:'team',agent_id:'agent',updated_at:'now'}],total:1};if(operation==='scenario_read')return {path:input.path,team_id:'team',agent_id:'agent',updated_at:'now',content:'历史资料'};throw Error('unknown');}};
 const seen=[],files=[];let visibility='team',version=0,status='draft';
 const fetch=async(url,options)=>{const path=new URL(url).pathname,body=JSON.parse(options.body);seen.push(path);let data={};
 if(path.endsWith('/auth/verify'))data={valid:true,user:{user_id:'user'}};
 else if(path.endsWith('/team-member/list'))data={total:1,items:[{user_id:'user',status:'active'}]};
 else if(path.endsWith('/agent/get'))data={agent_id:'agent',team_id:'team',owner_user_id:'user',status:'active'};
 else if(path.endsWith('/asset/get'))data={asset_id:body.asset_id,team_id:'team',owner_user_id:'user',asset_type:'llm_wiki',status:'active',visibility};
 else if(path.endsWith('/asset/update'))visibility=body.visibility;
 else if(path.endsWith('/wiki/create'))data={wiki_id:'wiki-1',team_id:'team',owner_user_id:'user',name:body.name};
 else if(path.endsWith('/wiki/get'))data={wiki_id:'wiki-1',status,version:String(version),page_count:status==='ready'?2:0};
 else if(path.endsWith('/raw/ls'))data={items:files};
 else if(path.endsWith('/raw/read'))data={items:files.filter(x=>body.filenames.includes(x.filename)).map(x=>({...x,preview_format:'markdown'}))};
 else if(path.endsWith('/raw/write')){files.push(...body.files);version++;}
 else if(path.endsWith('/wiki/ingest')){version++;status='pending';data={wiki_id:'wiki-1',status};}
 return Response.json({code:0,data});};
 const runtime=createAutoWikiRuntime({store,backend,fetch,intervalMs:1000});
 await runtime.tick();assert.equal(runtime.status()[0].state,'generating');assert.equal(files.length,2);assert.equal(seen.filter(x=>x.endsWith('/wiki/create')).length,1);assert.ok(files.every(x=>x.content.includes('未经独立核验')));
 status='ready';await runtime.tick();assert.equal(runtime.status()[0].state,'ready');assert.equal(seen.filter(x=>x.endsWith('/wiki/ingest')).length,1);await runtime.close();
});
