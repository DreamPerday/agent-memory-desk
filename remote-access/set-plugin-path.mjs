// Report the absolute paths baked into the two cordis.patch.yml files, and rewrite them
// to a given project dir. The DSH plugin descriptor hard-codes the machine's layout, so a
// clone on another machine points settingsFile at a path that does not exist there.
//
// Usage:
//   node remote-access/set-plugin-path.mjs --dry-run      # show current + target
//   node remote-access/set-plugin-path.mjs                # rewrite to this checkout
//   node remote-access/set-plugin-path.mjs --project-dir "D:/some/where"
import {readFile, writeFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const defaultProjectDir = dirname(repoRoot);

const i = process.argv.indexOf('--project-dir');
const projectDir = (i >= 0 ? process.argv[i + 1] : defaultProjectDir).replace(/\\/g, '/').replace(/\/+$/, '');
const dryRun = process.argv.includes('--dry-run');

// Windows path with doubled backslashes, as JSON inside YAML expects.
const target = `${projectDir}/memory-desk/data/connector.json`.replace(/\//g, '\\\\');

const files = ['full-connector/cordis.patch.yml', 'connector/cordis.patch.yml'];

for (const rel of files) {
  const path = resolve(repoRoot, rel);
  let text;
  try { text = await readFile(path, 'utf8'); } catch { console.log(`skip ${rel} (missing)`); continue; }

  const m = text.match(/"settingsFile":\s*"([^"]+)"/);
  const current = m ? m[1] : null;
  console.log(`${rel}\n  current: ${current ?? '(no settingsFile found)'}\n  target : ${target}`);

  if (!current) { continue; }
  if (current === target) { console.log('  already correct'); continue; }

  if (dryRun) { console.log('  dry run: not rewritten'); continue; }
  await writeFile(path, text.replace(current, target), 'utf8');
  console.log('  rewritten');
}

console.log(`\nproject dir: ${projectDir}`);
