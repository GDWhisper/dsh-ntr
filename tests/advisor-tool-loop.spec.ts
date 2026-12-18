/**
 * Advisor tool registration over the REAL host agent loop (testkit): the
 * `agent/created` announcement must finish unmasking an eligible root agent
 * before the host releases queued Turn 1 work, so Step 1 already sees the tool.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { AcpAdvisorToolRegistration } from '../src/bridge.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import type { AcpAdvisorSettings } from '../src/protocol.ts'

class UnusedAdapter extends LlmAdapter {
  async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return [{ provider, id: 'main', name: 'Main' }, { provider, id: 'advisor', name: 'Advisor' }]
  }

  async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model, context: { contextWindow: 100_000 } }
  }

  async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {}
}

describe('advisor tool over the real host agent loop', () => {
  it('exposes the tool immediately after creation only to an eligible root session', async () => {
    const ctx = new Context()
    try {
      await mountAgentLoopTestDependencies(ctx)
      const harness = await mountAgentLoopTestHarness(ctx)
      ctx.llm.registerAdapter(['test'], new UnusedAdapter() as never)
      const settings: AcpAdvisorSettings = {
        ...DEFAULT_ADVISOR_SETTINGS,
        enabled: true,
        mode: 'tool',
        nativeDefaultEnabled: true,
        model: { provider: 'test', model: 'advisor' },
      }
      const eligibleId = SessionId('advisor-tool-eligible')
      const hiddenId = SessionId('advisor-tool-hidden')
      const registration = new AcpAdvisorToolRegistration({
        ctx: ctx as never,
        settings: () => settings,
        eligible: async session => String(session.id) === String(eligibleId),
        consult: async () => 'Recheck the failing case before editing.',
      })
      await registration.sync()
      try {
        const eligible = await harness.create(eligibleId, { provider: 'test', model: 'main' })
        const hidden = await harness.create(hiddenId, { provider: 'test', model: 'main' })
        const eligibleAssembly = await ctx.systemPrompt.assemble({ scope: eligible, session: eligible.session })
        const hiddenAssembly = await ctx.systemPrompt.assemble({ scope: hidden, session: hidden.session })
        expect(eligibleAssembly.tools.some(tool => tool.name === 'advisor')).toBe(true)
        expect(hiddenAssembly.tools.some(tool => tool.name === 'advisor')).toBe(false)
        expect(eligibleAssembly.sections.some(section => section.text.includes('Call advisor BEFORE substantive work'))).toBe(true)
        expect(hiddenAssembly.sections.some(section => section.text.includes('Call advisor BEFORE substantive work'))).toBe(false)
        const guidance = eligibleAssembly.sections.find(section => section.text.includes('Call advisor BEFORE substantive work'))
        expect(guidance?.order).toBe(ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'))
        expect(eligibleAssembly.sections.filter(section => section.text.trim() !== '').slice(0, 2).map(section => section.name))
          .toEqual(['harness:identity', 'tool:advisor'])
      } finally {
        registration.dispose()
      }
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)
})
