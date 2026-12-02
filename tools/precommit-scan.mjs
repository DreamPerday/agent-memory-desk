// Pre-commit scan: secrets and encoding integrity.
//
// Two classes of defect this repository has actually shipped or nearly shipped:
//   1. a real key/token written into a tracked file;
//   2. a UTF-8 file rewritten by Windows PowerShell 5.1, which decodes with the ANSI
//      code page and turns every Chinese literal into mojibake (README.md hit this).
// Run before committing changes that touch docs or config templates.

import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';

const files = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACM'], {encoding: 'utf8'})
  .split('\n').map((s) => s.trim()).filter(Boolean);

if (!files.length) { console.log('no staged files'); process.exit(0); }

const SECRETS = [
  ['sk- key', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['64-hex token', /\b[a-f0-9]{64}\b/],
  ['bearer literal', /Bearer\s+[A-Za-z0-9._-]{20,}/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['aws key', /\bAKIA[A-Z0-9]{16}\b/],
];

let problems = 0;
for (const f of files) {
  let text;
  try { text = await readFile(f, 'utf8'); } catch { console.log(`skip ${f}`); continue; }

  const issues = [];
  const fffd = (text.match(/\uFFFD/g) ?? []).length;
  // A single replacement char is already corruption: it means bytes were decoded with
  // the wrong code page and written back.
  if (fffd > 0) issues.push(`mojibake (${fffd} U+FFFD)`);

  // Classic ANSI-as-UTF-8 damage looks like CJK-range characters where Latin text was,
  // but that is hard to detect safely, so only the replacement-char check is enforced.

  for (const [name, re] of SECRETS) if (re.test(text)) issues.push(name);

  if (issues.length) { problems++; console.log(`BAD  ${f} -> ${issues.join(', ')}`); }
  else console.log(`ok   ${f}`);
}

console.log(problems ? `\n${problems} file(s) need attention` : '\nclean');
process.exit(problems ? 1 : 0);
