import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {apply as start} from './index.mjs?memory-desk-live=1.0.2';
export {name,inject} from './index.mjs?memory-desk-live=1.0.2';
export async function apply(ctx,config){
 const options=JSON.parse(await readFile(resolve(config.settingsFile),'utf8'));
 const directory=resolve(options.ledgerDir);await mkdir(directory,{recursive:true});
 const report=value=>writeFile(join(directory,'connector-status.json'),JSON.stringify({time:new Date().toISOString(),...value}),{mode:0o600});
 await report({phase:'starting'});
 try{await start(ctx,config);await report({phase:'running'});}catch(error){await report({phase:'failed',name:String(error.name),message:String(error.message).slice(0,200)});throw error;}
}
