import {readFile} from 'node:fs/promises';
const html=await readFile(new URL('./public/index.html',import.meta.url),'utf8');
const js=await readFile(new URL('./public/app.js',import.meta.url),'utf8');
const ids=new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(x=>x[1]));
for(const item of js.matchAll(/\.id\s*=\s*'([^']+)'/g))ids.add(item[1]);
const missing=[...js.matchAll(/\$\('([^']+)'\)/g)].map(x=>x[1]).filter(x=>!ids.has(x));
const checks={htmlIDs:ids.size,missingIDs:[...new Set(missing)],unsafeHTML:/innerHTML|eval\(/.test(js),inlineScript:/<script(?![^>]*src)/.test(html),policySettings:ids.has('settings-agent-selection')&&ids.has('settings-auto-members')};
console.log(JSON.stringify(checks));if(missing.length||checks.unsafeHTML||checks.inlineScript||!checks.policySettings)process.exitCode=1;
