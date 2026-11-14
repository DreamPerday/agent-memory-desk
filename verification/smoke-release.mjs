import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {startServer} from '../server.mjs';
const root=dirname(dirname(fileURLToPath(import.meta.url)));
const dir=await mkdtemp(join(await realpath(tmpdir()),'memory-desk-release-smoke-'));
const patchPath=join(root,'full-connector','cordis.patch.yml'),before=await readFile(patchPath);
let app;
try{
 app=await startServer({dataDir:dir,port:0});
 const health=await (await fetch(app.url+'/health')).json();assert.equal(health.application,'Memory Desk');assert.equal(health.version,'2.0.2');
 const response=await fetch(app.url),html=await response.text();assert.equal(response.status,200);assert.match(response.headers.get('content-security-policy'),/worker-src 'self' blob:/);
 const scripts=[...html.matchAll(/src="([^"]+\.js)"/g)].map(x=>x[1]);assert(scripts.length>0);
 for(const script of scripts)assert.equal((await fetch(app.url+script)).status,200);
 const boot=await (await fetch(app.url+'/api/bootstrap')).json();assert.equal(boot.ok,true);assert.equal(boot.settings.credentialConfigured,false);
 const run=spawnSync(process.execPath,['prepare-connector.mjs'],{cwd:root,env:{...process.env,MEMORY_DESK_DATA_DIR:dir,MEMORY_DESK_PORT:'8436'},stdio:'inherit'});assert.equal(run.status,0);
 const paired=JSON.parse(await readFile(join(dir,'connector.json'),'utf8'));
 assert.equal(paired.ledgerDir,join(dir,'ledgers'));assert.equal(paired.serverURL,'http://127.0.0.1:8436');
 const patch=JSON.parse(await readFile(patchPath,'utf8'));assert.equal(patch[0].insert[0].name,'./full-host-v2.0.2.mjs');assert.equal(patch[0].insert[0].config.settingsFile,join(dir,'connector.json'));
 await import('../full-connector/full-host-v2.0.2.mjs');
 console.log(JSON.stringify({platform:process.platform,node:process.version,version:health.version,officialUI:true,staticBundles:scripts.length,emptyOnboarding:true,platformPairing:true,fullConnectorImport:true}));
}finally{
 await app?.close();await writeFile(patchPath,before);
 const actual=await realpath(dir);assert(actual.includes('memory-desk-release-smoke-'));await rm(actual,{recursive:true});
}
