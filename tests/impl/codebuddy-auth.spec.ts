import { describe, expect, it } from 'vitest'

import { codebuddyAuthStateOf } from '../../src/impl/codebuddy-auth.ts'

describe('codebuddyAuthStateOf', () => {
  it('reads a populated userInfo as authenticated', () => {
    expect(codebuddyAuthStateOf({ userInfo: { userId: 'u', userName: 'U' } })).toBe('authenticated')
    expect(codebuddyAuthStateOf({ userInfo: {} })).toBe('authenticated')
  })

  it('reads the empty not-signed-in shape as unauthenticated', () => {
    // `{ userInfo: undefined }` serializes to `{}` on the wire.
    expect(codebuddyAuthStateOf({})).toBe('unauthenticated')
    expect(codebuddyAuthStateOf({ userInfo: undefined })).toBe('unauthenticated')
    expect(codebuddyAuthStateOf({ userInfo: null })).toBe('unauthenticated')
  })

  it('treats a malformed or non-object answer as no evidence', () => {
    expect(codebuddyAuthStateOf(undefined)).toBeUndefined()
    expect(codebuddyAuthStateOf(null)).toBeUndefined()
    expect(codebuddyAuthStateOf('authenticated')).toBeUndefined()
    expect(codebuddyAuthStateOf({ userInfo: 'yes' })).toBeUndefined()
    expect(codebuddyAuthStateOf([])).toBeUndefined()
    expect(codebuddyAuthStateOf({ userInfo: [] })).toBeUndefined()
  })
})
