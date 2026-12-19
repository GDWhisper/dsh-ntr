import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = fileURLToPath(new URL('..', import.meta.url));
export const CAP = 1000;
export const WARN_CAP = 850;
export const SOFT_BUFFER = 30;
export const BYTES_WARN = 100 * 1024;
export const AGENTS_ROOT_LINES_WARN = 150;
export const AGENTS_ROOT_BYTES_WARN = 20 * 1024;
export const AGENTS_DETAIL_BYTES_WARN = 64 * 1024;
const SCAN_DIRS = ['src', 'tests', 'presets'];
const EXTS = new Set(['.ts', '.tsx', '.mjs']);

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
export function effectiveLineCount(text) {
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

function contentLineCount(text) {
  if (text === '') return 0;
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.length;
}

function formatKiB(bytes) {
  return `${Math.ceil(bytes / 1024)} KiB`;
}

export function evaluateWorkspace(root = defaultRoot) {
  const baselinePath = join(root, 'scripts', 'file-size-baseline.json');
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};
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
      const text = readFileSync(file, 'utf8');
      const lines = effectiveLineCount(text);
      const bytes = Buffer.byteLength(text, 'utf8');
      const locked = baseline[rel];
      if (locked === undefined) {
        if (lines > CAP) {
          errors.push(`${rel}: ${lines} 有效代码行，超出硬上限 ${CAP}，距安全线 ${WARN_CAP} 差 ${lines - WARN_CAP} 行——严禁删空行、删改注释、调顺序、合并语句或拆出 <60 行仅单处调用的碎片凑行数；请一次性迁出一个完整内聚职责（或将新功能写成独立模块、本文件只留接线）；若无清晰切口或连续 2 次仍卡住，立即停手并说明阻碍`);
        } else if (lines > WARN_CAP) {
          warnings.push(`${rel}: ${lines} 有效代码行，进入预警带（>${WARN_CAP}，硬上限 ${CAP}）——修 bug 可原地改，新增功能须先写成独立模块、本文件只留接线，严禁贴线凑数`);
        }
      } else if (lines > locked + SOFT_BUFFER) {
        errors.push(`${rel}: ${lines} 有效代码行，超出基线 ${locked} + 缓冲 ${SOFT_BUFFER}（硬上限 ${locked + SOFT_BUFFER}），距非基线上限 ${CAP} 差 ${lines - CAP} 行（建议一次降到 ≤${WARN_CAP} 安全线）——严禁删空行、删改注释、调顺序、合并语句或拆出 <60 行仅单处调用的碎片凑行数；请一次性迁出一个完整内聚职责；若无清晰切口或连续 2 次仍卡住，立即停手并说明阻碍`);
      } else if (lines > locked) {
        warnings.push(`${rel}: ${lines} 有效代码行，已超出基线 ${locked}（占用缓冲 ${lines - locked}/${SOFT_BUFFER}）——允许少量必要接线，禁止继续膨胀或压行凑数；新增功能须先写成独立模块`);
      } else if (lines <= CAP) {
        warnings.push(`${rel}: 有效代码行已降到 ${lines}（≤${CAP}），从基线删除该条目`);
      }
      if (bytes > BYTES_WARN) {
        warnings.push(`${rel}: 文件体积 ${formatKiB(bytes)}（>${formatKiB(BYTES_WARN)}）——请确认是否存在单行堆积或可拆分的长文本/逻辑`);
      }
    }
  }
  for (const rel of Object.keys(baseline)) {
    if (!seen.has(rel)) warnings.push(`${rel}: 文件已不存在，从基线删除该条目`);
  }

  // Advisory doc budgets: surface truncation / read-limit pressure without blocking edits.
  const agentsRoot = join(root, 'AGENTS.md');
  if (existsSync(agentsRoot)) {
    const text = readFileSync(agentsRoot, 'utf8');
    const lines = contentLineCount(text);
    const bytes = Buffer.byteLength(text, 'utf8');
    if (lines > AGENTS_ROOT_LINES_WARN) {
      warnings.push(`AGENTS.md: ${lines} 行，超出自定上限 ${AGENTS_ROOT_LINES_WARN} 行——请将细节下沉到 AGENTS/ 子文档`);
    }
    if (bytes > AGENTS_ROOT_BYTES_WARN) {
      warnings.push(`AGENTS.md: 文件体积 ${formatKiB(bytes)}（>${formatKiB(AGENTS_ROOT_BYTES_WARN)}）——长单行易触发 agent 规则截断，请精简摘要或下沉到 AGENTS/`);
    }
  }
  const agentsDir = join(root, 'AGENTS');
  if (existsSync(agentsDir)) {
    for (const ent of readdirSync(agentsDir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
      const bytes = Buffer.byteLength(readFileSync(join(agentsDir, ent.name), 'utf8'), 'utf8');
      if (bytes > AGENTS_DETAIL_BYTES_WARN) {
        warnings.push(`AGENTS/${ent.name}: 文件体积 ${formatKiB(bytes)}（>${formatKiB(AGENTS_DETAIL_BYTES_WARN)}）——超出单次舒适阅读体量，后续改动可按主题继续拆分`);
      }
    }
  }

  return { errors, warnings, scanned, baselineCount: Object.keys(baseline).length };
}

function main() {
  const { errors, warnings, scanned, baselineCount } = evaluateWorkspace();
  for (const w of warnings) console.warn(`[size] 提醒：${w}`);
  if (errors.length > 0) {
    for (const e of errors) console.error(`[size] 超限：${e}`);
    process.exit(1);
  }
  console.log(`[size] 通过：扫描 ${scanned} 个文件（有效代码行，预警 >${WARN_CAP}，非基线上限 ${CAP} 行，基线软缓冲 +${SOFT_BUFFER} 行），基线锁定 ${baselineCount} 个存量文件。`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
