import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const root=new URL('../',import.meta.url),sha=b=>createHash('sha256').update(b).digest('hex');
const log={};for(const platform of ['windows-auto-wiki','linux-r4']){const path=`verification/${platform}-tests.log`;try{const b=await readFile(new URL(path,root));const t=b.toString('utf8');log[platform]={tests:Number(t.match(/ℹ tests (\d+)/)?.[1]),pass:Number(t.match(/ℹ pass (\d+)/)?.[1]),fail:Number(t.match(/ℹ fail (\d+)/)?.[1]),sha256:sha(b)};}catch{log[platform]='missing';}}
const release=JSON.parse(await readFile(new URL('verification/release-2.0.2-r4.json',root),'utf8'));
for(const a of release.archives)if(sha(await readFile(new URL('dist/'+a.name,root)))!==a.sha256)throw Error('archive changed: '+a.name);
const fixture=new URL('verification/auto-wiki-fixture-cc4c42ca-ad66-422f-ae3c-a8e9ac4846d6/',root);
const files={};for(const f of ['evidence-resume.json','evidence-incremental-violet.json','reconciliation.json'])files[f]=sha(await readFile(new URL(f,fixture)));
const proof={at:new Date().toISOString(),release:release.version,platformTests:log,archives:release.archives,fixtureEvidence:files,limits:['fixture project is synthetic and shares a team with production','production project auto Wiki not enabled','no browser click/visual verification','official raw/write team-level permission mitigated but not fixed by Tencent']};
await writeFile(new URL('verification/auto-wiki-final-proof.json',root),JSON.stringify(proof,null,2)+'\n');console.log(JSON.stringify({release:release.version,platformTests:log,archives:release.archives.map(a=>a.sha256)}));
