import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname,resolve,join} from 'node:path';
import {openStore} from './store.mjs';
const appDir=dirname(fileURLToPath(import.meta.url));
const dataDir=resolve(process.env.MEMORY_DESK_DATA_DIR??join(appDir,'data'));
const store=await openStore(dataDir);
try{
 let previous={};try{previous=JSON.parse(await readFile(join(dataDir,'connector.json'),'utf8'));}catch{}
 const settings={...previous,serverURL:'http://127.0.0.1:'+(process.env.MEMORY_DESK_PORT??8436),tokenFile:store.tokenPath,ledgerDir:join(dataDir,'ledgers')};
 await mkdir(settings.ledgerDir,{recursive:true,mode:0o700});
 const legacyArg=process.argv.indexOf('--migrate-runtime');
 if(legacyArg>=0){const runtimeDir=resolve(process.argv[legacyArg+1]);await store.migrateLegacy({runtimeDir});settings.legacyStatePath=join(runtimeDir,'.gpt-memory-state','sync.sqlite');}
 const legacy=store.getBindings().find(b=>b.legacy);
 if(legacy&&!settings.proxyProject){settings.proxyProject={agentId:legacy.agentId,teamId:legacy.teamId};settings.proxyOwnedProviders=['deepseek-official'];}
 await store.saveSettings({proxyProject:settings.proxyProject??null,proxyOwnedProviders:settings.proxyOwnedProviders??[]});
 await writeFile(join(dataDir,'connector.json'),JSON.stringify(settings,null,2)+'\n',{mode:0o600});
 const patch=[{insert:[{id:'dsh-project-memory-full',name:'./full-host-v2.0.2.mjs',config:{settingsFile:join(dataDir,'connector.json')}}]}];
 await writeFile(join(appDir,'full-connector','cordis.patch.yml'),JSON.stringify(patch,null,2)+'\n');
 console.log('DSH full Tencent connector prepared. Install the full-connector folder using DSH plugin manager.');
 console.log(join(appDir,'full-connector'));
}finally{store.close();}
