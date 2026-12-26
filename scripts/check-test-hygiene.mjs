import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = fileURLToPath(new URL('..', import.meta.url));

/** Warn when a full-panel spec has at least this many plain `{ name }` *ByRole calls. */
export const PANEL_PLAIN_ROLE_WARN = 10;
/** Warn when a non-fake-timer spec contains a literal Promise/setTimeout sleep of at least this many ms. */
export const REAL_SLEEP_WARN_MS = 1_000;

const SPEC_EXT_RE = /\.spec\.tsx?$/;

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'throw', 'case', 'in', 'of', 'typeof', 'void', 'delete',
  'await', 'yield', 'new', 'else', 'do', 'instanceof',
]);

const REGEX_PRECEDING_PUNCT = new Set([
  '(', '[', '{', ',', ';', ':', '=', '!', '?', '&', '|', '^', '~',
  '+', '-', '*', '%', '<', '>', '=>', '&&', '||', '??',
]);

function canStartRegex(prev) {
  if (prev === undefined) return true;
  if (prev.kind === 'ident') return REGEX_PRECEDING_KEYWORDS.has(prev.value);
  if (prev.kind === 'punct') {
    // Never treat `</tag>` in JSX/TSX as a regex literal.
    if (prev.value === '<') return false;
    return REGEX_PRECEDING_PUNCT.has(prev.value);
  }
  return false;
}

/** Normalize a repo-relative POSIX path (forward slashes, no leading `./`). */
export function normalizeRepoPath(p) {
  return p.replaceAll('\\', '/').replace(/^\.\//, '');
}

/**
 * Lightweight JS/TS lexer that understands line/block comments, single/double
 * strings, nested template literals (`${...}`), and regex literals.
 *
 * Returns `{ tokens, code }` where `code` has comments replaced with spaces
 * (preserving newlines) and `tokens` holds non-comment lexical tokens.
 */
export function tokenize(source) {
  const tokens = [];
  let code = '';
  let i = 0;
  // Stack of `{ braceDepth }` for active template literal `${...}` expressions.
  const templateStack = [];

  const readTemplateChunk = (isHead) => {
    const start = i;
    let value = '';
    if (isHead) {
      code += '`';
      i += 1;
    }
    while (i < source.length) {
      const ch = source[i];
      if (ch === '\\' && i + 1 < source.length) {
        code += ch + source[i + 1];
        value += ch + source[i + 1];
        i += 2;
        continue;
      }
      if (ch === '`') {
        code += '`';
        i += 1;
        tokens.push({ kind: isHead ? 'template' : 'template_tail', value, start, end: i });
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        code += '${';
        i += 2;
        tokens.push({ kind: isHead ? 'template_head' : 'template_mid', value, start, end: i });
        templateStack.push({ braceDepth: 0 });
        return;
      }
      code += ch;
      value += ch;
      i += 1;
    }
    tokens.push({ kind: isHead ? 'template' : 'template_tail', value, start, end: i });
  };

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      code += ch;
      i += 1;
      continue;
    }

    // Line comment
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      code += ' ';
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      code += ' ';
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') code += '\n';
        i += 1;
      }
      if (i < source.length) i += 2;
      continue;
    }

    // Template literal head
    if (ch === '`') {
      readTemplateChunk(true);
      continue;
    }

    // Template expression brace tracking
    if (ch === '{' && templateStack.length > 0) {
      templateStack[templateStack.length - 1].braceDepth += 1;
      tokens.push({ kind: 'punct', value: '{', start: i, end: i + 1 });
      code += ch;
      i += 1;
      continue;
    }
    if (ch === '}' && templateStack.length > 0) {
      const top = templateStack[templateStack.length - 1];
      if (top.braceDepth === 0) {
        templateStack.pop();
        code += '}';
        i += 1;
        readTemplateChunk(false);
        continue;
      }
      top.braceDepth -= 1;
      tokens.push({ kind: 'punct', value: '}', start: i, end: i + 1 });
      code += ch;
      i += 1;
      continue;
    }

    // String literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      let value = '';
      code += ch;
      i += 1;
      while (i < source.length) {
        const c = source[i];
        if (c === '\\' && i + 1 < source.length) {
          code += c + source[i + 1];
          value += source[i + 1];
          i += 2;
          continue;
        }
        code += c;
        i += 1;
        if (c === quote) break;
        value += c;
      }
      tokens.push({ kind: 'string', value, start, end: i });
      continue;
    }

    // Regex literal
    if (ch === '/' && canStartRegex(tokens[tokens.length - 1])) {
      const start = i;
      let inClass = false;
      code += ch;
      i += 1;
      while (i < source.length) {
        const c = source[i];
        if (c === '\\' && i + 1 < source.length) {
          code += c + source[i + 1];
          i += 2;
          continue;
        }
        if (c === '\n') break;
        code += c;
        i += 1;
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
      }
      while (i < source.length && /[a-z]/i.test(source[i])) {
        code += source[i];
        i += 1;
      }
      tokens.push({ kind: 'regex', value: source.slice(start, i), start, end: i });
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) i += 1;
      const value = source.slice(start, i);
      code += value;
      tokens.push({ kind: 'ident', value, start, end: i });
      continue;
    }

    // Number literal
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < source.length && /[0-9_xXoObBa-fA-F.eE]/.test(source[i])) i += 1;
      const value = source.slice(start, i);
      code += value;
      tokens.push({ kind: 'number', value, start, end: i });
      continue;
    }

    // Multi-char punctuators relevant to regex context / arrows
    const two = ch + (next ?? '');
    if (two === '=>' || two === '&&' || two === '||' || two === '??') {
      code += two;
      tokens.push({ kind: 'punct', value: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }

    code += ch;
    tokens.push({ kind: 'punct', value: ch, start: i, end: i + 1 });
    i += 1;
  }

  return { tokens, code };
}

/** Strip JS/TS comments accurately while respecting strings, regexes, and template literals. */
export function stripComments(source) {
  return tokenize(source).code;
}

function findMatching(tokens, openIdx, openVal, closeVal) {
  let depth = 1;
  for (let i = openIdx + 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.kind === 'punct' && t.value === openVal) depth += 1;
    else if (t.kind === 'punct' && t.value === closeVal) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function* walkSpecs(dir) {
  if (!existsSync(dir)) return;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) yield* walkSpecs(p);
    else if (SPEC_EXT_RE.test(ent.name)) yield p;
  }
}

/**
 * Extract entries from `const IN_PROCESS_BRIDGE_SPECS[: Type] = [...]` in vitest.config.ts.
 * Returns `{ found, entries }` so callers can distinguish missing vs empty arrays.
 */
export function parseInProcessBridgeSpecs(vitestConfigText) {
  const { tokens } = tokenize(vitestConfigText);
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.kind !== 'ident' || t.value !== 'IN_PROCESS_BRIDGE_SPECS') continue;
    // Must be a variable declaration (`const`/`let`/`var IN_PROCESS_BRIDGE_SPECS`), not an import/reference.
    const declKw = tokens[i - 1];
    if (declKw === undefined || declKw.kind !== 'ident' || (declKw.value !== 'const' && declKw.value !== 'let' && declKw.value !== 'var')) {
      continue;
    }
    // Advance past optional `: TypeAnnotation` to `=`
    let j = i + 1;
    while (j < tokens.length && !(tokens[j].kind === 'punct' && tokens[j].value === '=')) {
      if (tokens[j].kind === 'punct' && tokens[j].value === ';') { j = tokens.length; break; }
      j += 1;
    }
    if (j >= tokens.length) continue;
    const open = j + 1;
    if (open >= tokens.length || tokens[open].kind !== 'punct' || tokens[open].value !== '[') continue;
    const close = findMatching(tokens, open, '[', ']');
    if (close === -1) return { found: false, entries: [] };
    const entries = [];
    for (let k = open + 1; k < close; k += 1) {
      if (tokens[k].kind === 'string' || tokens[k].kind === 'template') {
        entries.push(tokens[k].value);
      }
    }
    return { found: true, entries };
  }
  return { found: false, entries: [] };
}

const HARD_SPAWN_CALLS = new Set([
  'createBridgeHarness', 'createContinuableHarness', 'runAgyUsageProcess',
  'runLoginInWindow', 'runAgentInstall', 'spawn', 'spawnSync',
  'execFile', 'execFileSync', 'exec', 'execSync', 'fork',
]);

/** True when executable tokens invoke an OS process-spawning primitive or reference mock-agent/continuable-harness. */
export function hasHardSpawn(tokens) {
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if ((t.kind === 'string' || t.kind === 'template') && (t.value.includes('mock-agent.mjs') || t.value.includes('./continuable-harness.ts'))) {
      return true;
    }
    if (t.kind === 'ident' && HARD_SPAWN_CALLS.has(t.value)) {
      const prev = tokens[i - 1];
      const next = tokens[i + 1];
      // Skip property access like `fakeRunner.spawn(...)` or `db.exec(...)` and declarations like `function spawn()`.
      const isMember = prev !== undefined && prev.kind === 'punct' && prev.value === '.';
      const isDecl = prev !== undefined && prev.kind === 'ident' && prev.value === 'function';
      const isCall = next !== undefined && next.kind === 'punct' && next.value === '(';
      if (!isMember && !isDecl && isCall) return true;
    }
  }
  return false;
}

function hasBridgeRuntimeSignal(tokens) {
  if (hasHardSpawn(tokens)) return true;
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    if (tokens[i].kind === 'ident' && tokens[i].value === 'new'
      && tokens[i + 1].kind === 'ident' && (tokens[i + 1].value === 'BridgeManager' || tokens[i + 1].value === 'AgentBridge')) {
      return true;
    }
  }
  return false;
}

/** Check if `tokens[start..end)` contains an `await` not nested inside a child function/arrow expression. */
function containsDirectAwait(tokens, start, end) {
  for (let i = start; i < end; i += 1) {
    const t = tokens[i];
    if (t.kind === 'ident' && t.value === 'function') {
      // Skip nested function body
      let k = i + 1;
      while (k < end && !(tokens[k].kind === 'punct' && tokens[k].value === '{')) k += 1;
      if (k < end) {
        const close = findMatching(tokens, k, '{', '}');
        if (close !== -1) { i = close; continue; }
      }
    }
    if (t.kind === 'punct' && t.value === '=>') {
      // Skip nested arrow body
      const next = tokens[i + 1];
      if (next !== undefined && next.kind === 'punct' && next.value === '{') {
        const close = findMatching(tokens, i + 1, '{', '}');
        if (close !== -1) { i = close; continue; }
      } else {
        // Expression-bodied arrow: skip until `,` / `;` / `)` / `]` / `}` at depth 0
        let depth = 0;
        let k = i + 1;
        while (k < end) {
          const tk = tokens[k];
          if (tk.kind === 'punct') {
            if (tk.value === '(' || tk.value === '[' || tk.value === '{') depth += 1;
            else if (tk.value === ')' || tk.value === ']' || tk.value === '}') {
              if (depth === 0) break;
              depth -= 1;
            } else if ((tk.value === ',' || tk.value === ';') && depth === 0) break;
          }
          k += 1;
        }
        i = k - 1;
        continue;
      }
    }
    if (t.kind === 'ident' && t.value === 'await') return true;
  }
  return false;
}

/** Find the end index (exclusive) of a single statement starting at `start` (handles `if (...) stmt`, blocks, etc.). */
function findStatementEnd(tokens, start, limit, source) {
  if (start >= limit) return limit;
  const first = tokens[start];
  if (first.kind === 'punct' && first.value === '{') {
    const close = findMatching(tokens, start, '{', '}');
    return close === -1 ? limit : close + 1;
  }
  if (first.kind === 'ident' && (first.value === 'if' || first.value === 'for' || first.value === 'while')) {
    let p = start + 1;
    if (first.value === 'for' && tokens[p]?.kind === 'ident' && tokens[p].value === 'await') p += 1;
    if (p < limit && tokens[p].kind === 'punct' && tokens[p].value === '(') {
      const closeParen = findMatching(tokens, p, '(', ')');
      if (closeParen !== -1) return findStatementEnd(tokens, closeParen + 1, limit, source);
    }
  }
  let depth = 0;
  for (let i = start; i < limit; i += 1) {
    const t = tokens[i];
    if (t.kind === 'punct') {
      if (t.value === '(' || t.value === '[' || t.value === '{') depth += 1;
      else if (t.value === ')' || t.value === ']' || t.value === '}') {
        if (depth === 0) return i;
        depth -= 1;
      } else if (t.value === ';' && depth === 0) {
        return i + 1;
      }
    }
    if (depth === 0 && i > start && source.slice(tokens[i - 1].end, t.start).includes('\n')) {
      // ASI: a new statement starts on the next line when the previous token is not a continuation operator.
      const prev = tokens[i - 1];
      const continued = prev.kind === 'punct' && (prev.value === '.' || prev.value === ',' || prev.value === '+' || prev.value === '-' || prev.value === '&&' || prev.value === '||' || prev.value === '??' || prev.value === '?' || prev.value === ':' || prev.value === '=');
      const startsMember = t.kind === 'punct' && (t.value === '.' || t.value === '?');
      if (!continued && !startsMember) return i;
    }
  }
  return limit;
}

/** True when an `afterAll(async ...)` body serially awaits teardowns in a `for...of`, `for await`, or `while` loop. */
export function hasSequentialAfterAllLoop(sourceOrTokens, sourceText) {
  let tokens;
  let source;
  if (Array.isArray(sourceOrTokens)) {
    tokens = sourceOrTokens;
    source = sourceText ?? '';
  } else {
    const lexed = tokenize(sourceOrTokens);
    tokens = lexed.tokens;
    source = sourceOrTokens;
  }
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.kind !== 'ident' || t.value !== 'afterAll') continue;
    if (tokens[i + 1]?.kind !== 'punct' || tokens[i + 1].value !== '(') continue;
    const callClose = findMatching(tokens, i + 1, '(', ')');
    if (callClose === -1) continue;
    if (tokens[i + 2]?.kind !== 'ident' || tokens[i + 2].value !== 'async') continue;

    // Locate the hook body `{ ... }` (handles `async () => {`, `async (): Promise<void> => {`, `async function [name]() {`).
    let bodyOpen = -1;
    for (let k = i + 3; k < callClose; k += 1) {
      if (tokens[k].kind === 'punct' && tokens[k].value === '(') {
        const pClose = findMatching(tokens, k, '(', ')');
        if (pClose === -1) break;
        k = pClose;
        continue;
      }
      if (tokens[k].kind === 'punct' && tokens[k].value === '{') {
        bodyOpen = k;
        break;
      }
    }
    if (bodyOpen === -1) continue;
    const bodyClose = findMatching(tokens, bodyOpen, '{', '}');
    if (bodyClose === -1) continue;

    // Inspect loops inside `afterAll` body.
    for (let k = bodyOpen + 1; k < bodyClose; k += 1) {
      const tk = tokens[k];
      // Skip loops inside nested helper functions/arrows (e.g. an async thunk passed to Promise.allSettled).
      if (tk.kind === 'ident' && tk.value === 'function') {
        let b = k + 1;
        while (b < bodyClose && !(tokens[b].kind === 'punct' && tokens[b].value === '{')) b += 1;
        if (b < bodyClose) {
          const close = findMatching(tokens, b, '{', '}');
          if (close !== -1) { k = close; continue; }
        }
      }
      if (tk.kind === 'punct' && tk.value === '=>' && tokens[k + 1]?.kind === 'punct' && tokens[k + 1].value === '{') {
        const close = findMatching(tokens, k + 1, '{', '}');
        if (close !== -1) { k = close; continue; }
      }
      if (tk.kind === 'ident' && tk.value === 'for') {
        const isForAwait = tokens[k + 1]?.kind === 'ident' && tokens[k + 1].value === 'await';
        const pOpen = isForAwait ? k + 2 : k + 1;
        if (tokens[pOpen]?.kind !== 'punct' || tokens[pOpen].value !== '(') continue;
        const pClose = findMatching(tokens, pOpen, '(', ')');
        if (pClose === -1) continue;
        if (isForAwait) return true;
        // Check for a real `of` keyword (not `.of` property access).
        let isForOf = false;
        for (let h = pOpen + 1; h < pClose; h += 1) {
          if (tokens[h].kind === 'ident' && tokens[h].value === 'of' && !(tokens[h - 1]?.kind === 'punct' && tokens[h - 1].value === '.')) {
            isForOf = true;
            break;
          }
        }
        if (!isForOf) continue;
        const stmtEnd = findStatementEnd(tokens, pClose + 1, bodyClose, source);
        if (containsDirectAwait(tokens, pClose + 1, stmtEnd)) return true;
      } else if (tk.kind === 'ident' && tk.value === 'while') {
        if (tokens[k + 1]?.kind !== 'punct' || tokens[k + 1].value !== '(') continue;
        const pClose = findMatching(tokens, k + 1, '(', ')');
        if (pClose === -1) continue;
        const stmtEnd = findStatementEnd(tokens, pClose + 1, bodyClose, source);
        if (containsDirectAwait(tokens, pClose + 1, stmtEnd)) return true;
      }
    }
  }
  return false;
}

const ROLE_QUERY_METHODS = new Set(['getByRole', 'queryByRole', 'findByRole']);

/** Count `(screen | within(...)).(get|query|find)ByRole(role, { name: ... })` calls with only a `name` option. */
export function countPlainRoleQueries(sourceOrTokens) {
  const tokens = Array.isArray(sourceOrTokens) ? sourceOrTokens : tokenize(sourceOrTokens).tokens;
  let count = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.kind !== 'ident' || !ROLE_QUERY_METHODS.has(t.value)) continue;
    if (tokens[i - 1]?.kind !== 'punct' || tokens[i - 1].value !== '.') continue;
    // Receiver must be `screen` or `within(...)`
    const recvEnd = i - 2;
    let validRecv = tokens[recvEnd]?.kind === 'ident' && tokens[recvEnd].value === 'screen';
    if (!validRecv && tokens[recvEnd]?.kind === 'punct' && tokens[recvEnd].value === ')') {
      let depth = 1;
      let p = recvEnd - 1;
      while (p >= 0 && depth > 0) {
        if (tokens[p].kind === 'punct' && tokens[p].value === ')') depth += 1;
        else if (tokens[p].kind === 'punct' && tokens[p].value === '(') depth -= 1;
        p -= 1;
      }
      if (p >= 0 && tokens[p].kind === 'ident' && tokens[p].value === 'within') validRecv = true;
    }
    if (!validRecv) continue;
    if (tokens[i + 1]?.kind !== 'punct' || tokens[i + 1].value !== '(') continue;
    const callClose = findMatching(tokens, i + 1, '(', ')');
    if (callClose === -1) continue;

    // Split top-level arguments inside `ByRole(...)`.
    let depth = 0;
    let commaIdx = -1;
    for (let k = i + 2; k < callClose; k += 1) {
      const tk = tokens[k];
      if (tk.kind === 'punct') {
        if (tk.value === '(' || tk.value === '[' || tk.value === '{') depth += 1;
        else if (tk.value === ')' || tk.value === ']' || tk.value === '}') depth -= 1;
        else if (tk.value === ',' && depth === 0) { commaIdx = k; break; }
      }
    }
    if (commaIdx === -1) continue;
    const objOpen = commaIdx + 1;
    if (tokens[objOpen]?.kind !== 'punct' || tokens[objOpen].value !== '{') continue;
    const objClose = findMatching(tokens, objOpen, '{', '}');
    if (objClose === -1) continue;

    // Check that the options object has ONLY the single key `name`.
    const keys = [];
    let objDepth = 0;
    let atKey = true;
    for (let k = objOpen + 1; k < objClose; k += 1) {
      const tk = tokens[k];
      if (atKey && objDepth === 0) {
        if (tk.kind === 'ident' && tokens[k + 1]?.kind === 'punct' && tokens[k + 1].value === ':') {
          keys.push(tk.value);
          atKey = false;
          k += 1;
          continue;
        }
        if (tk.kind === 'ident' && (k + 1 === objClose || (tokens[k + 1]?.kind === 'punct' && tokens[k + 1].value === ','))) {
          keys.push(tk.value);
          atKey = false;
          continue;
        }
        // Spread or computed property: treat as non-plain
        keys.push('*');
        atKey = false;
        continue;
      }
      if (tk.kind === 'punct') {
        if (tk.value === '(' || tk.value === '[' || tk.value === '{') objDepth += 1;
        else if (tk.value === ')' || tk.value === ']' || tk.value === '}') objDepth -= 1;
        else if (tk.value === ',' && objDepth === 0) atKey = true;
      }
    }
    if (keys.length === 1 && keys[0] === 'name') count += 1;
  }
  return count;
}

const PANEL_HARNESS_MOUNT_IDENTS = new Set(['mountPanel', 'mountDefaults', 'mountDelegate']);

function hasFullPanelMount(rel, tokens) {
  if (tokens.some(t => t.kind === 'ident' && t.value === 'AcpSettingsSection')) return true;
  if (rel.startsWith('tests/panel/')) {
    return tokens.some(t => t.kind === 'ident' && PANEL_HARNESS_MOUNT_IDENTS.has(t.value));
  }
  return false;
}

function hasFakeTimersCall(tokens) {
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    if (tokens[i].kind === 'ident' && tokens[i].value === 'useFakeTimers'
      && tokens[i + 1].kind === 'punct' && tokens[i + 1].value === '(') {
      return true;
    }
  }
  return false;
}

// Matches `new Promise[<...>]((resolve) => setTimeout(resolve, N))`, `resolve => ...`, or `function(resolve) { ... }`.
const PROMISE_SLEEP_RE = /new\s+Promise(?:<[^>]*>)?\(\s*(?:(?:\([^)]*\)|\w+)\s*=>|function\s*\([^)]*\))\s*\{?\s*(?:return\s+)?setTimeout\(\s*\w+\s*,\s*(\d[\d_]*)\s*\)/g;

export function evaluateTestHygiene(root = defaultRoot) {
  const errors = [];
  const warnings = [];
  let scanned = 0;

  const vitestCfgPath = join(root, 'vitest.config.ts');
  let rawInProcess = [];
  if (existsSync(vitestCfgPath)) {
    const cfgText = readFileSync(vitestCfgPath, 'utf8');
    const parsed = parseInProcessBridgeSpecs(cfgText);
    if (!parsed.found && /\bIN_PROCESS_BRIDGE_SPECS\b/.test(stripComments(cfgText))) {
      errors.push('vitest.config.ts: 无法解析 IN_PROCESS_BRIDGE_SPECS 数组——请检查声明格式');
    }
    rawInProcess = parsed.entries;
  }

  const inProcessSet = new Set();
  for (const entry of rawInProcess) {
    const rel = normalizeRepoPath(entry);
    if (inProcessSet.has(rel)) {
      errors.push(`vitest.config.ts: IN_PROCESS_BRIDGE_SPECS 存在重复条目 ${rel}`);
      continue;
    }
    inProcessSet.add(rel);
    if (!existsSync(join(root, rel))) {
      errors.push(`vitest.config.ts: IN_PROCESS_BRIDGE_SPECS 指向不存在的文件 ${rel}`);
    }
  }

  const testsRoot = join(root, 'tests');
  for (const abs of walkSpecs(testsRoot)) {
    const rel = normalizeRepoPath(relative(root, abs));
    scanned += 1;
    const raw = readFileSync(abs, 'utf8');
    const { tokens, code } = tokenize(raw);

    // Rule 1 & 2: tests/bridge/ pool routing and parallel afterAll teardown.
    if (rel.startsWith('tests/bridge/')) {
      if (inProcessSet.has(rel)) {
        if (hasHardSpawn(tokens)) {
          errors.push(`${rel}: 已列入 IN_PROCESS_BRIDGE_SPECS，但源码包含真实子进程启动原语——请从 vitest.config.ts 移回 bridge 单进程池`);
        }
      } else {
        if (!hasBridgeRuntimeSignal(tokens)) {
          warnings.push(`${rel}: 位于 tests/bridge/ 却未见子进程或 BridgeManager 痕迹——若为纯内存单测，请登记到 vitest.config.ts 的 IN_PROCESS_BRIDGE_SPECS 以免占用 singleFork 串行队列`);
        }
        if (hasSequentialAfterAllLoop(tokens, raw)) {
          errors.push(`${rel}: afterAll 中存在串行 for...of / for await / while 清理循环——请改为 Promise.allSettled 并行清理并在失败时聚合抛错（见 AGENTS/testing.md）`);
        }
      }
    }

    // Rule 3: any spec mounting full AcpSettingsSection should use scoped byRole helpers.
    if (hasFullPanelMount(rel, tokens)) {
      const plainRoles = countPlainRoleQueries(tokens);
      if (plainRoles >= PANEL_PLAIN_ROLE_WARN) {
        warnings.push(`${rel}: 挂载完整 AcpSettingsSection 且含 ${plainRoles} 处纯 { name } 的 screen/within.*ByRole 调用（>=${PANEL_PLAIN_ROLE_WARN}）——建议改用 tests/panel/harness.ts 的 byRole/queryByRole/findByRole（见 AGENTS/testing.md）`);
      }
    }

    // Rule 4: flag long real-clock sleeps in non-fake-timer specs.
    if (!hasFakeTimersCall(tokens)) {
      const longSleeps = [];
      for (const m of code.matchAll(PROMISE_SLEEP_RE)) {
        const ms = Number(m[1].replaceAll('_', ''));
        if (ms >= REAL_SLEEP_WARN_MS) longSleeps.push(ms);
      }
      if (longSleeps.length > 0) {
        const totalMs = longSleeps.reduce((a, b) => a + b, 0);
        warnings.push(`${rel}: 未使用 fake timers 但含 ${longSleeps.length} 处 >=${REAL_SLEEP_WARN_MS}ms 真实 sleep（合计 ${totalMs}ms）——能用 vi.useFakeTimers() 或压缩测试 tuning 时请避免长真等`);
      }
    }
  }

  return { errors, warnings, scanned, inProcessCount: inProcessSet.size };
}

function main() {
  const { errors, warnings, scanned, inProcessCount } = evaluateTestHygiene();
  for (const w of warnings) console.warn(`[test-hygiene] 提醒：${w}`);
  if (errors.length > 0) {
    for (const e of errors) console.error(`[test-hygiene] 违规：${e}`);
    process.exit(1);
  }
  console.log(`[test-hygiene] 通过：扫描 ${scanned} 个测试文件（IN_PROCESS_BRIDGE_SPECS=${inProcessCount}），${warnings.length} 条提醒。`);
}

function isDirectEntry() {
  if (!process.argv[1]) return false;
  const canonical = (p) => {
    try { return realpathSync(p); } catch { return resolve(p); }
  };
  const a = canonical(process.argv[1]);
  const b = canonical(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

if (isDirectEntry()) {
  main();
}
