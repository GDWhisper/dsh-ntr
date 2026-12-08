import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const CAP = 1000;
const SOFT_BUFFER = 30;
const SCAN_DIRS = ['src', 'tests', 'presets'];
const EXTS = new Set(['.ts', '.tsx', '.mjs']);
const baseline = JSON.parse(readFileSync(join(root, 'scripts', 'file-size-baseline.json'), 'utf8'));

function* walk(dir) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) yield* walk(p);
    else if (EXTS.has(extname(ent.name))) yield p;
  }
}

/**
 * Count effective source lines (excluding blank lines and pure `//`, `/* ... *\/`,
 * `{/* ... *\/}` comment lines) so size checks never incentivize stripping docs or formatting.
 */
function effectiveLineCount(text) {
  if (text === '') return 0;
  let count = 0;
  let blockKind = null; // 'js' | 'jsx'
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (blockKind !== null) {
      const idx = line.indexOf('*/');
      if (idx === -1) continue;
      let rest = line.slice(idx + 2).trim();
      if (blockKind === 'jsx' && rest.startsWith('}')) rest = rest.slice(1).trim();
      blockKind = null;
      if (!rest || rest.startsWith('//')) continue;
      count++;
      continue;
    }
    if (line.startsWith('//')) continue;
    if (line.startsWith('{/*')) {
      const idx = line.indexOf('*/', 3);
      if (idx === -1) { blockKind = 'jsx'; continue; }
      let rest = line.slice(idx + 2).trim();
      if (rest.startsWith('}')) rest = rest.slice(1).trim();
      if (!rest || rest.startsWith('//')) continue;
    } else if (line.startsWith('/*')) {
      const idx = line.indexOf('*/', 2);
      if (idx === -1) { blockKind = 'js'; continue; }
      const rest = line.slice(idx + 2).trim();
      if (!rest || rest.startsWith('//')) continue;
    }
    count++;
  }
  return count;
}

const errors = [];
const warnings = [];
const seen = new Set();
let scanned = 0;

for (const dir of SCAN_DIRS) {
  const abs = join(root, dir);
  if (!existsSync(abs)) continue;
  for (const file of walk(abs)) {
    const rel = relative(root, file).split('\\').join('/');
    seen.add(rel);
    scanned++;
    const lines = effectiveLineCount(readFileSync(file, 'utf8'));
    const locked = baseline[rel];
    if (locked === undefined) {
      if (lines > CAP) {
        errors.push(`${rel}: ${lines} 有效代码行，超出上限 ${CAP}——请按职责拆分模块；严禁删空行、删注释或把多条语句合并到同一行凑行数`);
      }
    } else if (lines > locked + SOFT_BUFFER) {
      errors.push(`${rel}: ${lines} 有效代码行，超出基线 ${locked} + 缓冲 ${SOFT_BUFFER}（硬上限 ${locked + SOFT_BUFFER}）——请将一段内聚职责拆出到独立模块；严禁删空行、删注释或把多条语句合并到同一行凑行数`);
    } else if (lines > locked) {
      warnings.push(`${rel}: ${lines} 有效代码行，已超出基线 ${locked}（占用缓冲 ${lines - locked}/${SOFT_BUFFER}）——允许少量必要接线，禁止继续膨胀或压缩排版凑行数；后续新增逻辑请拆出子模块`);
    } else if (lines <= CAP) {
      warnings.push(`${rel}: 有效代码行已降到 ${lines}（≤${CAP}），从基线删除该条目`);
    }
  }
}
for (const rel of Object.keys(baseline)) {
  if (!seen.has(rel)) warnings.push(`${rel}: 文件已不存在，从基线删除该条目`);
}

for (const w of warnings) console.warn(`[size] 提醒：${w}`);
if (errors.length > 0) {
  for (const e of errors) console.error(`[size] 超限：${e}`);
  process.exit(1);
}
console.log(`[size] 通过：扫描 ${scanned} 个文件（有效代码行，非基线上限 ${CAP} 行，基线软缓冲 +${SOFT_BUFFER} 行），基线锁定 ${Object.keys(baseline).length} 个存量文件。`);