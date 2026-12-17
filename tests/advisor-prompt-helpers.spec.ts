/**
 * Shared advisor prompt helpers: one synthetic input, one relay wrapper and
 * one system prompt built by the same module the service imports.
 */
import { describe, expect, it } from 'vitest'
import { advisorReviewNote, advisorSystemPrompt, buildAdvisorRelayText } from '../src/impl.ts'

describe('advisor prompt helpers are consistent with the service', () => {
  it('uses the shared prompt helpers for the mid/final notes', () => {
    expect(advisorReviewNote('mid')).toContain('check partway through')
    expect(buildAdvisorRelayText('x', 'mid')).toContain('not from the user')
    expect(advisorSystemPrompt('strict', false)).toContain('"verdict":"no_concerns"')
  })
})
