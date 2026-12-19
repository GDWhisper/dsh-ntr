import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AGENTS_DETAIL_BYTES_WARN,
  AGENTS_ROOT_BYTES_WARN,
  AGENTS_ROOT_LINES_WARN,
  BYTES_WARN,
  CAP,
  SOFT_BUFFER,
  WARN_CAP,
  effectiveLineCount,
  evaluateWorkspace,
} from '../scripts/check-file-size.mjs'

const temps: string[] = []

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-size-gate-'))
  temps.push(dir)
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'scripts', 'file-size-baseline.json'), '{}', 'utf8')
  return dir
}

function codeLines(n: number): string {
  return Array.from({ length: n }, (_, i) => `export const v${i} = ${i}`).join('\n') + '\n'
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true })
  }
})

describe('check-file-size guardrail', () => {
  it('excludes blank lines and pure JS/JSX comment lines from effective line counts', () => {
    const sample = [
      '',
      '// single-line comment',
      '/* single block */',
      '/*',
      ' * multi-line block',
      ' */',
      '{/* jsx block',
      ' * comment',
      ' */}',
      'export const a = 1',
      '/* inline */ export const b = 2',
      '',
    ].join('\n')
    expect(effectiveLineCount(sample)).toBe(2)
  })

  it('warns in the early band without failing, stays quiet at WARN_CAP, and fails past CAP', () => {
    const root = makeRoot()
    writeFileSync(join(root, 'src', 'quiet.ts'), codeLines(WARN_CAP), 'utf8')
    writeFileSync(join(root, 'src', 'warn.ts'), codeLines(WARN_CAP + 1), 'utf8')
    writeFileSync(join(root, 'src', 'cap.ts'), codeLines(CAP), 'utf8')
    writeFileSync(join(root, 'src', 'over.ts'), codeLines(CAP + 1), 'utf8')

    const result = evaluateWorkspace(root)
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toContain('src/over.ts')
    expect(result.errors[0]).toContain(`距安全线 ${WARN_CAP} 差 ${CAP + 1 - WARN_CAP} 行`)
    expect(result.errors[0]).toContain('连续 2 次仍卡住')
    expect(result.warnings.some(w => w.includes('src/quiet.ts'))).toBe(false)
    expect(result.warnings.some(w => w.includes('src/warn.ts') && w.includes(`>${WARN_CAP}`) && w.includes('新增功能须先写成独立模块'))).toBe(true)
    expect(result.warnings.some(w => w.includes('src/cap.ts') && w.includes(`>${WARN_CAP}`))).toBe(true)
  })

  it('preserves baseline soft buffer and deletion reminders', () => {
    const root = makeRoot()
    writeFileSync(join(root, 'scripts', 'file-size-baseline.json'), JSON.stringify({
      'src/buf.ts': 1100,
      'src/fail.ts': 1100,
      'src/clean.ts': 1100,
      'src/gone.ts': 1100,
    }), 'utf8')
    writeFileSync(join(root, 'src', 'buf.ts'), codeLines(1100 + SOFT_BUFFER), 'utf8')
    writeFileSync(join(root, 'src', 'fail.ts'), codeLines(1100 + SOFT_BUFFER + 1), 'utf8')
    writeFileSync(join(root, 'src', 'clean.ts'), codeLines(CAP), 'utf8')

    const result = evaluateWorkspace(root)
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toContain('src/fail.ts')
    expect(result.errors[0]).toContain(`距非基线上限 ${CAP} 差 ${1100 + SOFT_BUFFER + 1 - CAP} 行`)
    expect(result.warnings.some(w => w.includes('src/buf.ts') && w.includes(`${SOFT_BUFFER}/${SOFT_BUFFER}`))).toBe(true)
    expect(result.warnings.some(w => w.includes('src/clean.ts') && w.includes('从基线删除'))).toBe(true)
    expect(result.warnings.some(w => w.includes('src/gone.ts') && w.includes('文件已不存在'))).toBe(true)
  })

  it('emits advisory byte-size and AGENTS doc budget warnings without blocking', () => {
    const root = makeRoot()
    writeFileSync(join(root, 'src', 'wide.ts'), `export const s = '${'x'.repeat(BYTES_WARN)}'\n`, 'utf8')
    writeFileSync(join(root, 'AGENTS.md'), `${'a'.repeat(AGENTS_ROOT_BYTES_WARN + 1)}\n${'b\n'.repeat(AGENTS_ROOT_LINES_WARN)}`, 'utf8')
    mkdirSync(join(root, 'AGENTS'), { recursive: true })
    writeFileSync(join(root, 'AGENTS', 'big.md'), 'c'.repeat(AGENTS_DETAIL_BYTES_WARN + 1), 'utf8')

    const result = evaluateWorkspace(root)
    expect(result.errors).toHaveLength(0)
    expect(result.warnings.some(w => w.includes('src/wide.ts') && w.includes('文件体积'))).toBe(true)
    expect(result.warnings.some(w => w.includes('AGENTS.md') && w.includes('超出自定上限'))).toBe(true)
    expect(result.warnings.some(w => w.includes('AGENTS.md') && w.includes('文件体积'))).toBe(true)
    expect(result.warnings.some(w => w.includes('AGENTS/big.md') && w.includes('文件体积'))).toBe(true)
  })
})
