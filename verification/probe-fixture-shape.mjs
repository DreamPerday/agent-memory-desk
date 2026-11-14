import {openStore} from '../store.mjs';
import {createBackend} from '../backend.mjs';
import {fileURLToPath} from 'node:url';
const real=await openStore(fileURLToPath(new URL('../data',import.meta.url)));
const binding={id:'bind-fixture',generation:'fixture',enabled:true,teamId:'team-og77zq07cr',agentId:'agt-p4uy4pyyls',userId:'usr-og77rn8p3s',sessionId:'session-fixture-wiki'};
const getBindings=()=>[binding];const backend=createBackend({...real,getBindings,mutateBinding:async()=>{throw Error('unsupported');}});
try{for(const operation of ['core_read','scenario_ls']){const result=await backend.bridgeOfficial({bindingId:binding.id,generation:binding.generation,operation,input:{}});console.log(JSON.stringify({operation,keys:Object.keys(result??{}),entries:Array.isArray(result?.entries)?result.entries.length:null,total:result?.total??null,hasContent:typeof result?.content==='string'}));}}finally{real.close();}
