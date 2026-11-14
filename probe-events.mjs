import {readFileSync,openSync,readSync,fstatSync,closeSync} from 'node:fs';
import {zstdDecompressSync} from 'node:zlib';
const MAGIC=Buffer.from([0x28,0xB5,0x2F,0xFD]);
export function readSessionRecords(file){
 const fd=openSync(file,'r');let buf;try{const size=fstatSync(fd).size;buf=Buffer.alloc(size);readSync(fd,buf,0,size,0);}finally{closeSync(fd);}
 const records=[];let off=0;
 while(off<buf.length){
  if(buf.readUInt32LE(off)!==0xFD2FB528)break;
  const next=buf.indexOf(MAGIC,off+4),end=next<0?buf.length:next;
  let text;try{text=zstdDecompressSync(buf.subarray(off,end)).toString('utf8');}catch{break;}
  for(const line of text.split('\n'))if(line.trim()){try{records.push(JSON.parse(line));}catch{}}
  off=end;
 }
 return records;
}
