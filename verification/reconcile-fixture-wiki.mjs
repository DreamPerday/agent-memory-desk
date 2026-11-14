// One-time reconciliation for our own synthetic fixture only. Never retries create.
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {openStore} from '../store.mjs';
import {createBackend} from '../backend.mjs';
import {createAutoWikiTransport} from '../auto-wiki-transport.mjs';
import {createAutoWiki} from '../auto-wiki.mjs';
const root=fileURLToPath(new URL('..',import.meta.url)),dir=join(root,'verification','auto-wiki-fixture-cc4c42ca-ad66-422f-ae3c-a8e9ac4846d6');
const real=await openStore(join(root,'data'));const b={id:'bind-fixture',generation:'fixture',enabled:true,teamId:'team-og77zq07cr',agentId:'agt-p4uy4pyyls',userId:'usr-og77rn8p3s',sessionId:'session-fixture-wiki'};
const store={...real,dir,getBindings:()=>[b],getSessions:()=>[],mutateBinding:async()=>{throw Error('UNSUPPORTED');}},backend=createBackend({...store});
const transport=createAutoWikiTransport({store,backend}).bind(b.id,b.generation),scope={teamId:b.teamId,agentId:b.agentId,userId:b.userId};
const engine=createAutoWiki({dbPath:join(dir,'auto-wiki.sqlite'),scope,transport:{readSources:async()=>[],call:async()=>{throw Error('UNSUPPORTED');}}});
try{
 const state=engine.status(),wikiId='wiki-5gt3y9o3';if(state.wikiId!==null||state.intent?.operation!=='wiki/create'||state.name!=='auto-wiki-abf517e0-1422-4c6d-8882-084b0dbc2e37')throw Error('UNEXPECTED_STATE');
 const asset=await transport.assetGet(wikiId);if(asset.asset_id!==wikiId||asset.team_id!==b.teamId||asset.owner_user_id!==b.userId||asset.status!=='draft'||asset.visibility!=='team')throw Error('ASSET_MISMATCH');
 await transport.ensurePrivate(wikiId);const now=await transport.assetGet(wikiId);if(now.visibility!=='private')throw Error('PRIVATE_UNCONFIRMED');
 const detail=await transport.get(wikiId),raw=await transport.rawList(wikiId);
 if(detail.name!==state.name||detail.team_id!==b.teamId||detail.owner_user_id!==b.userId||detail.status!=='draft'||!Array.isArray(raw.items)||raw.items.length!==0)throw Error('WIKI_MISMATCH');
 engine.resolveUnknown({operationId:state.intent.id,outcome:'applied',result:{wiki_id:wikiId,team_id:b.teamId,name:state.name}});
 const evidence={at:new Date().toISOString(),fixtureAgent:b.agentId,wikiId,verifiedName:true,ownerAndTeam:true,emptyBeforeReconcile:true,privateBeforeContent:true,createRetried:false};
 await writeFile(join(dir,'reconciliation.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
}finally{engine.close();real.close();}
