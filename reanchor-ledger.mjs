// RETRACTED diagnostic: changing activation was not necessary. Keep this file as
// historical evidence only; never apply it to a live or archived ledger again.
if(process.argv.includes('--apply'))throw new Error('RETRACTED: ledger re-anchoring is disabled. See verification/corrections-20261113.md.');
import {readFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {zstdDecompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
const MAGIC=Buffer.from([0x28,0xB5,0x2F,0xFD]);
function records(file){
  const buf=readFileSync(file);const out=[];let off=0;
  while(off<buf.length){
    if(buf.readUInt32LE(off)!==0xFD2FB528)break;
    const next=buf.indexOf(MAGIC,off+4),end=next<0?buf.length:next;
    try{for(const line of zstdDecompressSync(buf.subarray(off,end)).toString('utf8').split('\n'))if(line.trim()){try{out.push(JSON.parse(line));}catch{}}}catch{break;}
    off=end;
  }
  return out;
}
const sessionId=process.argv[2],generation=process.argv[3];
const activation=Number(process.argv[4]);
const root=process.env.USERPROFILE+'/.dsh/sessions/--D-~517B~732A--/'+sessionId;
const fs=await import('node:fs');
// Find the live session file (name may vary across DSH versions).
const name=fs.readdirSync(root).find(n=>n.startsWith('session.'));
console.log(JSON.stringify({file:name,activation}));
const ev=records(join(root,name)).filter(r=>Number.isSafeInteger(r.seq));
const start=ev.find(e=>e.seq>=activation&&e.type==='turn/start');
const lastComplete=[...ev].reverse().find(e=>e.type==='turn/end'&&e.seq>activation);
console.log(JSON.stringify({nextTurnStart:start?.seq,lastTurnEnd:lastComplete?.seq,maxSeq:ev.at(-1)?.seq}));
if(process.argv[5]==='--apply'&&start){
  const path=join(process.cwd(),'data','ledgers',generation+'.full-v2.sqlite');
  const db=new DatabaseSync(path);
  const row=db.prepare('SELECT payload FROM full_state WHERE singleton=1').get();
  const s=JSON.parse(row.payload);
  // Re-anchor the ledger at the next genuine turn boundary so a mid-turn
  // activation from an earlier version cannot keep wedging the ledger. The
  // stored header hash was bound to the old boundary and must be rebuilt.
  s.config.activationSeq=start.seq;s.nextSeq=start.seq;s.config.firstOwnSeq=Math.min(s.config.firstOwnSeq??0,start.seq);
  s.headerHash=null;s.prefixHash='0'.repeat(64);s.lastTurn=-1;
  db.prepare('UPDATE full_state SET payload=? WHERE singleton=1').run(JSON.stringify(s));
  db.close();
  console.log(JSON.stringify({reanchoredTo:start.seq}));
}
