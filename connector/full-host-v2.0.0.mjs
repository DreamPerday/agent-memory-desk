import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {apply as start} from './index.mjs?full-core=2.0.0';
export {name,inject} from './index.mjs?full-core=2.0.0';
export async function apply(ctx,config){
 const options=JSON.parse(await readFile(resolve(config.settingsFile),'utf8'));
 const directory=resolve(options.ledgerDir);await mkdir(directory,{recursive:true});
 const report=value=>writeFile(join(directory,'connector-status.json'),JSON.stringify({time:new Date().toISOString(),...value}),{mode:0o600});
 await report({phase:'starting',version:'2.0.0-beta.1'});
 try{await start(ctx,config);await report({phase:'running',version:'2.0.0-beta.1'});}catch(e){await report({phase:'failed',version:'2.0.0-beta.1',code:/^[A-Z_]{1,48}$/.test(e.code??'')?e.code:'START_FAILED'});throw e;}
}
