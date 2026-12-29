/**
 * The roster write path (split plan P3b): explicit detect, save, delete and
 * the connection-form dry run. Moved verbatim out of `tests/store.spec.ts`,
 * which still drives the same facade — the service is reached through
 * `AcpStore`.
 */

import { describe, expect, it, vi } from 'vitest'

describe('AcpStore agent management', () => {
  it('detectAgents queries endpoint and updates state', async () => {
    const rpcCalls: Array<{ channel: string; endpoint: string; payload: unknown }> = []
    const store = new (await import('../../src/client/store.ts')).AcpStore(
      async (channel, endpoint, payload) => {
        rpcCalls.push({ channel, endpoint, payload })
        if (endpoint === 'agents/detect') {
          return { ok: true, value: { agents: [{ id: 'pi', name: 'Pi Agent', detected: true, defaultCommand: 'pi-acp', defaultArgs: [] }] } }
        }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )

    await store.detectAgents()
    const state = store.getSnapshot()
    expect(state.detectedAgents).toHaveLength(1)
    expect(state.detectedAgents[0].id).toBe('pi')
    expect(state.detecting).toBe(false)
    expect(state.detectSummary).toBe('已检测 1 个预设：1 个已安装，其余可从「添加智能体」启用。')
  })

  it('detectAgents reports the fallback preset list as the summary when the host detects nothing', async () => {
    const store = new (await import('../../src/client/store.ts')).AcpStore(
      async (_channel, endpoint) => {
        if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )
    await store.detectAgents()
    const state = store.getSnapshot()
    expect(state.detectedAgents.length).toBeGreaterThan(0)
    expect(state.detectSummary).toContain('个预设')
  })

  it('clears the previous detect summary when a re-detect fails', async () => {
    let failing = false
    const store = new (await import('../../src/client/store.ts')).AcpStore(
      async (_channel, endpoint) => {
        if (endpoint === 'agents/detect') {
          if (failing) return { ok: false, error: { code: 'internal', message: 'host offline' } }
          return { ok: true, value: { agents: [{ id: 'pi', name: 'Pi Agent', detected: true, defaultCommand: 'pi-acp', defaultArgs: [] }] } }
        }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )
    await store.detectAgents()
    expect(store.getSnapshot().detectSummary).toContain('个预设')
    failing = true
    await store.detectAgents()
    const state = store.getSnapshot()
    // The stale success line must not sit next to the failure notice.
    expect(state.detectSummary).toBeUndefined()
    expect(state.detecting).toBe(false)
    expect(state.notice).toBe('host offline')
  })

  it('saveAgent and deleteAgent trigger RPC calls and resync', async () => {
    const endpoints: string[] = []
    const store = new (await import('../../src/client/store.ts')).AcpStore(
      async (channel, endpoint, payload) => {
        endpoints.push(endpoint)
        if (endpoint === 'agents/list') return { ok: true, value: { agents: [] } }
        if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
        if (endpoint === 'agents/detect') return { ok: true, value: { agents: [] } }
        return { ok: true, value: { done: true } }
      },
      (zh) => zh,
    )

    await store.saveAgent({ id: 'pi', command: 'pi-acp', args: [] })
    expect(endpoints).toContain('agent/save')
    expect(endpoints).toContain('agents/list')

    await store.deleteAgent('pi')
    expect(endpoints).toContain('agent/delete')
  })

  it('testAgent posts the form payload as-is and returns the host verdict', async () => {
    const payloads: Array<Record<string, unknown>> = []
    const store = new (await import('../../src/client/store.ts')).AcpStore(
      async (_channel, endpoint, payload) => {
        if (endpoint === 'agent/test') {
          payloads.push(payload as Record<string, unknown>)
          return { ok: true, value: { ok: false, error: 'spawn ENOENT', durationMs: 12, stderr: [] } }
        }
        return { ok: true, value: {} }
      },
      (zh) => zh,
    )

    const verdict = await store.testAgent({ id: 'pi', command: 'pi-acp', args: [], npmPackage: 'pi-acp', env: { KEY: 'v' } })
    expect(payloads[0]).toEqual({ id: 'pi', command: 'pi-acp', args: [], npmPackage: 'pi-acp', env: { KEY: 'v' } })
    // A reachable-but-broken agent is a verdict, not a thrown error.
    expect(verdict).toMatchObject({ ok: false, error: 'spawn ENOENT' })

    // Old host build: the unknown-endpoint failure becomes a localized notice.
    const oldStore = new (await import('../../src/client/store.ts')).AcpStore(
      async () => ({ ok: false, error: { code: 'unknown_endpoint', message: 'acp: unknown endpoint agent/test' } }),
      (zh) => zh,
    )
    await expect(oldStore.testAgent({ id: 'pi', command: 'pi-acp' })).rejects.toThrow(/unknown endpoint agent\/test/)
    expect(oldStore.getSnapshot().notice).toContain('重启 dsh web')
  })

  it('toggles setAgentChatDelegate optimistically, rolls back on error, and clears on agent/exposure', async () => {
    let failWrite = false
    let serverAllowChatDelegate = false
    const calls: Array<{ endpoint: string; payload: unknown }> = []
    const store = new (await import('../../src/client/store.ts')).AcpStore(
      async (_channel, endpoint, payload) => {
        calls.push({ endpoint, payload })
        if (endpoint === 'agents/detect') {
          return {
            ok: true,
            value: {
              agents: [{
                id: 'pi', name: 'Pi Agent', detected: true, defaultCommand: 'pi-acp', defaultArgs: [],
                currentConfig: {
                  id: 'pi', title: 'pi', command: 'pi-acp', args: [], env: {}, allowedCwdRoots: [],
                  ...(serverAllowChatDelegate ? { allowChatDelegate: true } : {}),
                },
              }],
            },
          }
        }
        if (endpoint === 'agent/set-chat-delegate') {
          if (failWrite) return { ok: false, error: { code: 'persist_failed', message: 'disk full' } }
          serverAllowChatDelegate = (payload as { allowChatDelegate: boolean }).allowChatDelegate
          return { ok: true, value: { done: true } }
        }
        if (endpoint === 'agents/list') return { ok: true, value: { agents: [] } }
        if (endpoint === 'sessions/list') return { ok: true, value: { sessions: [] } }
        return { ok: true, value: { done: true } }
      },
      zh => zh,
    )

    await store.detectAgents()
    await store.setAgentChatDelegate('pi', true)
    expect(calls.find(c => c.endpoint === 'agent/set-chat-delegate')?.payload).toEqual({ agentId: 'pi', allowChatDelegate: true })
    expect(store.getSnapshot().detectedAgents[0]?.currentConfig?.allowChatDelegate).toBe(true)

    // External `agent/exposure` without `allowChatDelegate` clears the stale flag.
    await (store as unknown as { applyEvent(e: unknown): Promise<void> }).applyEvent({
      type: 'agent/exposure',
      agentId: 'pi',
      autoDiscoverModels: true,
      skillsMcpEnabled: true,
      sharedMcpEnabled: true,
    })
    expect(store.getSnapshot().detectedAgents[0]?.currentConfig?.allowChatDelegate).toBeUndefined()

    // Failed RPC rolls back optimistic value and surfaces notice.
    failWrite = true
    await expect(store.setAgentChatDelegate('pi', true)).rejects.toThrow('disk full')
    expect(store.getSnapshot().detectedAgents[0]?.currentConfig?.allowChatDelegate).toBeUndefined()
    expect(store.getSnapshot().notice).toBe('disk full')
  })

  it('keeps client fallback presets aligned with bridge AGENT_PRESETS and matches preset commands', async () => {
    const { AGENT_PRESETS } = await import('../../src/bridge/state-paths.ts')
    const { DEFAULT_KNOWN_PRESETS } = await import('../../src/client/store/presets.ts')
    expect(DEFAULT_KNOWN_PRESETS).toEqual(
      AGENT_PRESETS.map(p => ({
        id: p.id,
        name: p.name,
        description: p.description,
        detected: false,
        defaultCommand: p.defaultCommand,
        defaultArgs: p.defaultArgs,
        ...(p.defaultEnv === undefined ? {} : { defaultEnv: p.defaultEnv }),
      })),
    )
    // Every entry must be spawnable exactly as written: unique id, a command,
    // and argv entries the panel can paste without rewriting them.
    const presetIds = AGENT_PRESETS.map(p => p.id)
    expect(new Set(presetIds).size).toBe(presetIds.length)
    for (const preset of AGENT_PRESETS) {
      expect(preset.defaultCommand).not.toBe('')
      expect(preset.defaultCommand.trim()).toBe(preset.defaultCommand)
      expect(preset.executables.length).toBeGreaterThan(0)
      for (const arg of preset.defaultArgs) {
        expect(arg.trim()).toBe(arg)
        expect(arg).not.toBe('')
      }
    }
    // Non-typical argument shapes are pinned literally: `--acp=true` is one
    // argv entry (not two), and `vibe-acp` takes no argument at all.
    expect(AGENT_PRESETS.find(p => p.id === 'junie')).toMatchObject({
      defaultCommand: 'junie',
      defaultArgs: ['--acp=true'],
    })
    expect(AGENT_PRESETS.find(p => p.id === 'vibe')).toMatchObject({
      defaultCommand: 'vibe-acp',
      defaultArgs: [],
    })
    expect(AGENT_PRESETS.find(p => p.id === 'qwen')).toMatchObject({
      defaultCommand: 'qwen',
      defaultArgs: ['--acp'],
      description: 'Qwen Code — run as `qwen --acp` over stdio',
    })
    expect(AGENT_PRESETS.find(p => p.id === 'grok')).toMatchObject({
      name: 'Grok Build',
      executables: ['grok'],
      defaultCommand: 'grok',
      defaultArgs: ['agent', 'stdio'],
      description: 'Grok Build — run as `grok agent stdio` over stdio',
    })
    // Registry-aligned additions: one vendor CLI entry and one adapter entry,
    // enough to pin the shape both files must agree on.
    expect(AGENT_PRESETS.find(p => p.id === 'gemini')).toMatchObject({
      name: 'Gemini CLI',
      executables: ['gemini'],
      defaultCommand: 'gemini',
      defaultArgs: ['--acp'],
      description: 'Gemini CLI — run as `gemini --acp` over stdio',
    })
    expect(AGENT_PRESETS.find(p => p.id === 'glm')).toMatchObject({
      name: 'GLM Agent',
      executables: ['npx'],
      defaultCommand: 'npx',
      defaultArgs: ['-y', 'glm-acp-agent'],
      description: 'GLM Agent ACP bridge — run as `npx -y glm-acp-agent` over stdio',
    })
    expect(AGENT_PRESETS.find(p => p.id === 'qoder-cn-acp')).toMatchObject({
      name: 'Qoder CN (ACP v2)',
      executables: ['qoder-agent-acp'],
      defaultCommand: 'qoder-agent-acp',
      defaultArgs: [],
      defaultEnv: { QODERCLI_PATH: 'qoderclicn' },
      install: { kind: 'npm', package: 'qoder-agent-acp' },
      acpProtocol: 'v2',
    })
    const { isAcpV2Agent } = await import('../../src/bridge/acp-v2-identity.ts')
    const { detectHostAgents } = await import('../../src/bridge/process.ts')
    expect(isAcpV2Agent({ id: 'qoder-cn-acp' })).toBe(true)
    const detectedCn = detectHostAgents([]).find(entry => entry.id === 'qoder-cn-acp')
    expect(detectedCn?.defaultEnv).toEqual({ QODERCLI_PATH: 'qoderclicn' })
    expect(AGENT_PRESETS.find(p => p.id === 'phanthy')).toMatchObject({
      name: 'Phanthy Code',
      homepage: 'https://code.phanthy.com',
      executables: ['phanthy-codeo'],
      defaultCommand: 'phanthy-codeo',
      defaultArgs: ['acp'],
      install: { kind: 'npm', package: '@phanthy/phanthy-codeo' },
    })
  })
})
