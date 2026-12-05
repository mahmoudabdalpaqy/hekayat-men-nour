// Both launchers download ffmpeg/ffprobe and the Arabic font from pinned URLs. Their SHA-256 tables must agree,
// or one platform silently gets a different (or unpinned) binary. Run in the test suite.
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

export function pinsFromBash(text) {
  const pins = {};
  const re = /^\s{4}([\w.-]+\.gz)\)\s+echo ([0-9a-f]{64})\s*;;/gm;
  let m;
  while ((m = re.exec(text))) pins[m[1]] = m[2];
  const font = text.match(/FONT_SHA='([0-9a-f]{64})'/);
  if (font) pins['NotoSansArabic-v2.013.zip'] = font[1];
  return pins;
}

export function pinsFromPs1(text) {
  const pins = {};
  const re = /'([\w.-]+\.gz)'\s*=\s*'([0-9a-f]{64})'/g;
  let m;
  while ((m = re.exec(text))) pins[m[1]] = m[2];
  const font = text.match(/\$fontSha\s*=\s*'([0-9a-f]{64})'/);
  if (font) pins['NotoSansArabic-v2.013.zip'] = font[1];
  return pins;
}

export function pinsFromCjs(text) {
  const pins = {};
  const re = /asset: '([\w.-]+\.gz)', sha: '([0-9a-f]{64})'/g;
  let m;
  while ((m = re.exec(text))) pins[m[1]] = m[2];
  return pins;
}

const bash = pinsFromBash(read('start.sh'));
const ps1 = pinsFromPs1(read('desktop/start.ps1'));

const problems = [];
for (const [name, hash] of Object.entries(ps1)) {
  if (!bash[name]) problems.push(`${name} is pinned in desktop/start.ps1 but not in start.sh`);
  else if (bash[name] !== hash) problems.push(`${name}: start.sh has ${bash[name]}, desktop/start.ps1 has ${hash}`);
}
const cjs = pinsFromCjs(read('desktop/electron-main.cjs'));
for (const [name, hash] of Object.entries(cjs)) {
  if (!bash[name]) problems.push(`${name} is pinned in desktop/electron-main.cjs but not in start.sh`);
  else if (bash[name] !== hash) problems.push(`${name}: start.sh has ${bash[name]}, desktop/electron-main.cjs has ${hash}`);
}
if (Object.keys(bash).length < 9) problems.push(`only ${Object.keys(bash).length} pins found in start.sh, expected the 8 ffmpeg/ffprobe assets and the font`);

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`pins agree: ${Object.keys(bash).length} assets pinned in both launchers`);
