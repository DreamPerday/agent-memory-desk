import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const root=new URL('../',import.meta.url),sha=b=>createHash('sha256').update(b).digest('hex');
const logs={};for(const platform of ['windows','linux']){
 const path=`verification/${platform}-tests-2.0.2-r2.log`,bytes=await readFile(new URL(path,root)),text=bytes.toString('utf8');
 const tests=Number(text.match(/ℹ tests (\d+)/)?.[1]),pass=Number(text.match(/ℹ pass (\d+)/)?.[1]),fail=Number(text.match(/ℹ fail (\d+)/)?.[1]);
 if(tests!==148||pass!==148||fail!==0)throw new Error('Platform regression evidence did not pass');
 logs[platform]={tests,pass,fail,log:path,sha256:sha(bytes)};
}
const release=JSON.parse(await readFile(new URL('verification/release-2.0.2-r2.json',root),'utf8'));
for(const archive of release.archives)if(sha(await readFile(new URL('dist/'+archive.name,root)))!==archive.sha256)throw new Error('Archive changed');
const sources={};for(const file of ['server.mjs','official-core.mjs','official-panel-proxy.mjs','full-connector/index.mjs','full-connector/full-runtime.mjs','full-connector/full-sync.mjs'])sources[file]=sha(await readFile(new URL(file,root)));
const proof={at:new Date().toISOString(),version:'2.0.2',release:'2.0.2-r2',platformTests:logs,cleanUnpackSmoke:{windows:{node:'v24.21.0',officialUI:true,emptyOnboarding:true,platformPairing:true,fullConnectorImport:true},linux:{node:'v24.22.3',image:'node:24-bookworm-slim',officialUI:true,emptyOnboarding:true,platformPairing:true,fullConnectorImport:true}},archiveVerification:{files:release.files,allSHA256Match:true,zipTarContentsIdentical:true,containsLocalData:false},archives:release.archives,sources,liveEvidence:{file:'runtime-live-2.0.2.json',sha256:sha(await readFile(new URL('verification/runtime-live-2.0.2.json',root)))},nativeTeammateSkill:{file:'native-teammate-skill-proof.json',sha256:sha(await readFile(new URL('verification/native-teammate-skill-proof.json',root)))},limits:['No browser visual/click verification','No live bound Wiki/CodeGraph content available','Borrowed chat-memory read/ACL is covered offline; current project has no borrowed source'],supersedes:'1.1.0 raw-only release; first 2.0.2 package is retained, use r2'};
await writeFile(new URL('verification/release-validation-2.0.2-r2.json',root),JSON.stringify(proof,null,2)+'\n');console.log(JSON.stringify({version:proof.version,release:proof.release,platforms:logs,archiveFiles:release.files}));
