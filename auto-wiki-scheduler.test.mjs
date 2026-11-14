import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAutoWikiScheduler} from './auto-wiki-scheduler.mjs';
const root={enabled:true,id:'root',generation:'g',teamId:'t',agentId:'a',userId:'u'};
test('one execution per project, preferring an enabled lead and ignoring legacy',async()=>{
 const called=[];const s=createAutoWikiScheduler({getBindings:()=>[{...root,id:'child',parentBindingId:'root'},root,{...root,id:'old',agentId:'b',legacy:true},{...root,id:'other',agentId:'c'}],runProject:async b=>called.push(b.id)});
 await s.tick();assert.deepEqual(called,['root','other']);await s.close();
});
test('overlapping ticks share work and close prevents future work',async()=>{
 let release,started=0;const wait=new Promise(r=>release=r);const s=createAutoWikiScheduler({getBindings:()=>[root],runProject:async()=>{started++;await wait;}});
 const a=s.tick(),b=s.tick();assert.equal(a,b);await Promise.resolve();assert.equal(started,1);const closing=s.close();release();await closing;await s.tick();assert.equal(started,1);
});
test('one failing project does not stop others and raw errors are not emitted',async()=>{
 const called=[],errors=[];const s=createAutoWikiScheduler({getBindings:()=>[root,{...root,id:'second',agentId:'b'}],runProject:async b=>{called.push(b.id);if(b.id==='root')throw new Error('secret content');},onError:e=>errors.push(e)});
 await s.tick();assert.deepEqual(called,['root','second']);assert.deepEqual(errors,[{bindingId:'root',code:'AUTO_WIKI_FAILED'}]);await s.close();
});
