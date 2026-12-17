/**
 * Advisor service over the REAL host agent loop (testkit): proves the
 * `agent/pre-step` enter injection, the turn-stopping steer round-trip and the
 * session plugin record write/read against the installed host packages.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { AcpAdvisorService } from '../src/bridge.ts'
import type { AcpAdvisorHost } from '../src/bridge.ts'
import { EventHub } from '../src/impl.ts'
import { DEFAULT_ADVISOR_SETTINGS } from '../src/protocol.ts'
import type { AcpAdvisorSettings } from '../src/protocol.ts'

class AdvisorLoopAdapter extends LlmAdapter {
  readonly mainCalls: GenerateOptions[] = []
  readonly advisorCalls: GenerateOptions[] = []

  async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return [
      { provider, id: 'main', name: 'Main' },
      { provider, id: 'advisor', name: 'Advisor' },
    ]
  }

  async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return {
      provider,
      id: model,
      name: model,
      context: { contextWindow: 100_000 },
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
    }
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.purpose === 'advisor') {
      this.advisorCalls.push(options)
      const text = JSON.stringify({ verdict: 'advice', advice: 'Please double-check the requested range.' })
      return (async function* (): AsyncIterable<StreamChunk> {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'usage', usage: { inputTokens: 40, outputTokens: 8 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    }
    this.mainCalls.push(options)
    const text = 'final answer'
    return (async function* (): AsyncIterable<StreamChunk> {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })()
  }
}

describe('advisor with the real host agent loop', () => {
  it('steers delivery advice into a real turn and persists the session switch record', async () => {
    const ctx = new Context()
    try {
      await mountAgentLoopTestDependencies(ctx)
      const harness = await mountAgentLoopTestHarness(ctx)
      const adapter = new AdvisorLoopAdapter()
      ctx.llm.registerAdapter(['test'], adapter as never)
      const settings: AcpAdvisorSettings = {
        ...DEFAULT_ADVISOR_SETTINGS,
        enabled: true,
        mode: 'proactive',
        model: { provider: 'test', model: 'advisor' },
        reviewEverySteps: 10,
        nativeDefaultEnabled: true,
        deliveryReview: true,
      }
      const hub = new EventHub()
      const host: AcpAdvisorHost = {
        hub,
        settings: () => settings,
        getLlm: () => ctx.llm as never,
        onEvent: (name, listener) => (ctx as unknown as { on(name: string, listener: (...args: never[]) => unknown): () => void }).on(name, listener),
        sessions: () => ctx.sessions as never,
      }
      const service = new AcpAdvisorService(host)
      const dispose = service.attach()
      try {
        const id = SessionId('advisor-loop-1')
        const agent = await harness.create(id, { provider: 'test', model: 'main' })
        const before = await service.sessionState(String(id))
        expect(before).toMatchObject({ eligible: true, visible: true, enabled: true, configured: true })
        const written = await service.setSession(String(id), true)
        expect(written).toMatchObject({ eligible: true, enabled: true, recorded: true, configured: true })

        agent.followup({
          id: 'user-1',
          role: 'user',
          content: [{ type: 'text', text: 'Please check the range 3-50.' }],
          source: { kind: 'user' },
        } as never)
        await agent.whenIdle()

        expect(adapter.advisorCalls).toHaveLength(1)
        expect(adapter.advisorCalls[0].purpose).toBe('advisor')
        expect(adapter.advisorCalls[0].tools).toBeUndefined()
        expect(adapter.advisorCalls[0].sessionId).toBeUndefined()
        expect(adapter.mainCalls).toHaveLength(2)
        const relay = adapter.mainCalls[1].messages.find(message => (message.source as { kind?: string } | undefined)?.kind === 'dsh-ntr')
        expect(relay).toBeDefined()
        expect((relay?.source as { form?: string }).form).toBe('relay')
        expect(JSON.stringify(relay?.content)).toContain('Please double-check the requested range.')
      } finally {
        dispose()
      }
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)
})
