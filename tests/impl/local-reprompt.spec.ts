import { describe, expect, it } from 'vitest'
import {
  LOCAL_REPROMPT_HANDOFF_MAX,
  composeLocalReprompt,
  localRepromptHandoff,
} from '../../src/impl.ts'

const INSTRUCTION = 'The previous turn was interrupted because a new message arrived. Continue from the partial output below without repeating work that is already complete.'

function partialBody(handoff: string): string {
  const open = '<partial-output>\n'
  const close = '\n</partial-output>'
  expect(handoff.startsWith(`${INSTRUCTION}\n\n${open}`)).toBe(true)
  expect(handoff.endsWith(close)).toBe(true)
  return handoff.slice(open.length + INSTRUCTION.length + 2, -close.length)
}

describe('localRepromptHandoff', () => {
  it('returns undefined without partial output', () => {
    expect(localRepromptHandoff(undefined)).toBeUndefined()
    expect(localRepromptHandoff('')).toBeUndefined()
    expect(localRepromptHandoff(' \n\t ')).toBeUndefined()
  })

  it('wraps non-empty partial output with resume instructions', () => {
    expect(localRepromptHandoff('finished\npartial')).toBe(
      `${INSTRUCTION}\n\n<partial-output>\nfinished\npartial\n</partial-output>`,
    )
  })

  it('preserves non-empty surrounding whitespace', () => {
    expect(partialBody(localRepromptHandoff('  partial\n') ?? '')).toBe('  partial\n')
  })

  it('keeps the last 32,000 characters and reports the omitted prefix', () => {
    const prefix = 'old'.repeat(20)
    const suffix = 'x'.repeat(LOCAL_REPROMPT_HANDOFF_MAX)
    const body = partialBody(localRepromptHandoff(prefix + suffix) ?? '')

    expect(body).toBe(
      `[${prefix.length} characters omitted from the beginning; the most recent output is preserved.]\n${suffix}`,
    )
    expect(body).not.toContain(prefix)
  })

  it('does not mark an omission at the exact limit', () => {
    const exact = 'x'.repeat(LOCAL_REPROMPT_HANDOFF_MAX)
    expect(partialBody(localRepromptHandoff(exact) ?? '')).toBe(exact)
  })

  it('does not split a surrogate pair at the truncation boundary', () => {
    // A UTF-16 slice(-32_000) would begin at this emoji's low surrogate.
    const prefix = '0123456789'
    const tail = `🚀${'z'.repeat(LOCAL_REPROMPT_HANDOFF_MAX - 1)}`
    const body = partialBody(localRepromptHandoff(prefix + tail) ?? '')
    const marker = `[${prefix.length} characters omitted from the beginning; the most recent output is preserved.]\n`

    expect(body).toBe(marker + tail)
    expect(body.slice(marker.length)).not.toContain('\uFFFD')
    expect(Array.from(body.slice(marker.length))).toHaveLength(LOCAL_REPROMPT_HANDOFF_MAX)
  })
})

describe('composeLocalReprompt', () => {
  it('returns the next message unchanged without partial output', () => {
    expect(composeLocalReprompt(undefined, 'next')).toBe('next')
    expect(composeLocalReprompt('', '  next\n')).toBe('  next\n')
    expect(composeLocalReprompt(' \n\t ', 'next')).toBe('next')
  })

  it('combines the handoff and new-message blocks with one blank line', () => {
    expect(composeLocalReprompt('partial', 'next message')).toBe(
      `${INSTRUCTION}\n\n<partial-output>\npartial\n</partial-output>\n\n<new-message>\nnext message\n</new-message>`,
    )
  })

  it('preserves an empty new message inside the block when handing off', () => {
    expect(composeLocalReprompt('partial', '')).toBe(
      `${INSTRUCTION}\n\n<partial-output>\npartial\n</partial-output>\n\n<new-message>\n\n</new-message>`,
    )
  })
})
