// Read-only diagnostic: report which event inside the failing range is rejected.
// It never writes to any ledger or calls the official service.
import {openStore} from './store.mjs';
import {fileURLToPath} from 'node:url';
const store=await openStore(fileURLToPath(new URL('./data/',import.meta.url)));
const out=[];
try{
 const s=store.getSettings();
 const mod=await import('node:sqlite');
 const binding=(store.getBindings()??[]).find(b=>b.enabled&&b.sessionId===process.argv[2]);
 out.push({binding:binding?.sessionId,activationSeq:binding?.status?.activationSeq,nextSeq:binding?.status?.nextSeq,error:binding?.status?.error});
 // Show the shape of the first events from the activation boundary of the live session.
 const path=fileURLToPath(new URL('./data/ledgers/'+binding.generation+'.full-v2.sqlite',import.meta.url));
 const db=new mod.DatabaseSync(path,{readOnly:true});
 const row=db.prepare('SELECT payload FROM full_state WHERE singleton=1').get();
 const st=JSON.parse(row.payload);
 out.push({fullState:{activationSeq:st.config.activationSeq,nextSeq:st.nextSeq,headerHash:!!st.headerHash,sourceOwner:st.config.sourceOwner,proxyOwnedProviders:st.config.proxyOwnedProviders}});
 out.push({outbox:db.prepare('SELECT pipeline,status,COUNT(*) n FROM outbox GROUP BY pipeline,status').all()});
 db.close();
 console.log(JSON.stringify(out,null,2));
} finally {store.close();}
