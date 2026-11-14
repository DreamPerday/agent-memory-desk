// Project-level scheduling; all authorization and durable mutation lives in the engine.
// One pass at a time; members sharing an agent never spawn duplicate project work.
export function createAutoWikiScheduler({getBindings,runProject,intervalMs=15*60*1000,onError=()=>{}}={}) {
 if(typeof getBindings!=='function'||typeof runProject!=='function'||!Number.isSafeInteger(intervalMs)||intervalMs<1000)throw new Error('INVALID_CONFIG');
 let closed=false,active=null,timer=null;
 const tick=()=>{
  if(closed)return Promise.resolve();
  if(active)return active;
  active=(async()=>{
   const rows=await getBindings();
   if(!Array.isArray(rows))throw new Error('INVALID_BINDINGS');
   const projects=new Map();
   for(const b of rows){
    if(b?.enabled!==true||b.legacy===true||!['id','generation','teamId','agentId','userId'].every(k=>typeof b[k]==='string'&&b[k]))continue;
    const key=JSON.stringify([b.teamId,b.agentId,b.userId]);
    const prev=projects.get(key);
    if(!prev||(!b.parentBindingId&&prev.parentBindingId))projects.set(key,b);
   }
   for(const b of projects.values()){
    if(closed)break;
    try{await runProject(b);}catch(e){onError({bindingId:b.id,code:typeof e?.code==='string'&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:'AUTO_WIKI_FAILED'});}
   }
  })().catch(()=>{onError({code:'AUTO_WIKI_SCHEDULER_FAILED'});}).finally(()=>{active=null;});
  return active;
 };
 return Object.freeze({tick,start(){if(closed||timer)return;timer=setInterval(()=>void tick(),intervalMs);timer.unref?.();void tick();},async close(){closed=true;if(timer)clearInterval(timer);timer=null;await active;}});
}
