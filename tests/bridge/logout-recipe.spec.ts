/**
 * The verified logout table's pure composition: which definitions get an
 * entry, that the def's own args never leak into the logout line, and that
 * the line the panel shows is the line the host refuses to deviate from.
 */

import { describe, expect, it } from 'vitest'
import { displayLogoutCommand, logoutCommandParts, logoutRecipeOf } from '../../src/bridge/logout-recipe.ts'

describe('logoutRecipeOf', () => {
  it('answers only for the measured program, whatever the path / suffix', () => {
    expect(logoutRecipeOf({ command: 'opencode' })).toEqual(['auth', 'logout'])
    expect(logoutRecipeOf({ command: 'C:\\Users\\vacio\\bin\\OpenCode.EXE' })).toEqual(['auth', 'logout'])
    expect(logoutRecipeOf({ command: 'opencode.cmd' })).toEqual(['auth', 'logout'])
  })

  it('has no entry for a program whose logout was never measured', () => {
    // qodercli has `login` but no logout command (measured), and an unknown
    // binary must never inherit the opencode recipe.
    expect(logoutRecipeOf({ command: 'qodercli' })).toBeUndefined()
    expect(logoutRecipeOf({ command: 'opencode-fork' })).toBeUndefined()
    expect(logoutRecipeOf({ command: 'codebuddy' })).toBeUndefined()
  })

  it('keys on the configured program, never on the agent id or args', () => {
    expect(logoutRecipeOf({ command: 'opencode', args: ['acp'] })).toEqual(['auth', 'logout'])
  })
})

describe('logoutCommandParts', () => {
  it('runs the recipe argv only — the def args belong to the ACP invocation', () => {
    const parts = logoutCommandParts({ command: 'opencode', args: ['acp', '--port', '1'] }, {})
    expect(parts.program).toBe('opencode')
    expect(parts.args).toEqual(['auth', 'logout'])
  })

  it('layers the def env over the host env (a def-level proxy must apply)', () => {
    const parts = logoutCommandParts({ command: 'opencode', env: { HTTPS_PROXY: 'http://def', KEEP: 'yes' } }, { HTTPS_PROXY: 'http://host', PATH: '/bin', UNSET: undefined })
    expect(parts.env.HTTPS_PROXY).toBe('http://def')
    expect(parts.env.KEEP).toBe('yes')
    expect(parts.env.PATH).toBe('/bin')
    // An undefined host value is dropped, not serialized as "undefined".
    expect('UNSET' in parts.env).toBe(false)
  })
})

describe('displayLogoutCommand', () => {
  it('is the exact line the host will refuse to deviate from', () => {
    const parts = logoutCommandParts({ command: 'C:\\Program Files\\opencode\\opencode.exe' }, {})
    const shown = displayLogoutCommand(parts)
    // A path with a space is quoted, so what the user confirms is ONE program
    // token plus the recipe argv — not two words that would run something else.
    expect(shown).toBe('"C:\\Program Files\\opencode\\opencode.exe" auth logout')
  })

  it('leaves a plain program unquoted', () => {
    expect(displayLogoutCommand(logoutCommandParts({ command: 'opencode' }, {}))).toBe('opencode auth logout')
  })
})
