/**
 * ACP v2 normalization (pure): initialize/session/update/permission/state
 * projections and the plugin-internal child markers consumed by the main-chat
 * filter and the subagent detail view.
 */
import { describe, expect, it } from 'vitest'
import {
  ACP_V2_CHILD_SESSION_META_KEY,
  ACP_V2_PARENT_CALL_META_KEY,
  acpV2ChildSessionIdOf,
  acpV2ContentText,
  acpV2IdleOutcome,
  acpV2LaunchInfoOf,
  isAcpV2OnlyFailure,
  isAcpV2ProjectedUpdate,
  isChildSessionUpdate,
  modesFromConfigOptions,
  normalizeAcpV2Initialize,
  normalizeAcpV2PermissionRequest,
  normalizeAcpV2SessionResult,
  normalizeAcpV2Update,
  toAcpV2McpServers,
  subagentParentToolCallIdOf,
  withAcpV2ChildMarker,
  withAcpV2ChildSessionMarker,
} from '../../src/impl.ts'

const MODE_OPTIONS = [
  { configId: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'alpha', options: [{ value: 'alpha', name: 'Alpha' }] },
  { configId: 'mode', name: 'Permission mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'yolo', name: 'Yolo' }] },
]

describe('normalizeAcpV2Initialize', () => {
  it('projects info/capabilities/auth methods onto the v1 read shape', () => {
    const summary = normalizeAcpV2Initialize({
      protocolVersion: 2,
      info: { name: 'qoder-agent-acp', title: 'Qoder', version: '0.3.1' },
      capabilities: {
        session: { prompt: { image: {}, embeddedContext: {} }, fork: {}, delete: {}, mcp: { http: {} } },
        auth: { status: {} },
      },
      authMethods: [{ type: 'terminal', methodId: 'qoder-login', name: 'Sign in', args: ['login'] }],
    })
    expect(summary.protocolVersion).toBe(2)
    expect(summary.agentInfo).toEqual({ name: 'qoder-agent-acp', title: 'Qoder', version: '0.3.1' })
    expect(summary.agentCapabilities).toMatchObject({
      loadSession: true,
      promptCapabilities: { image: true, embeddedContext: true },
      sessionCapabilities: { list: {}, fork: {}, delete: {} },
      mcpCapabilities: { http: true, sse: false },
    })
    // capabilities.auth.status is an extension, not an ACP logout capability.
    expect((summary.agentCapabilities as Record<string, unknown>).auth).toBeUndefined()
    expect(summary.authMethods).toHaveLength(1)
    expect(summary.authMethods[0]).toMatchObject({ id: 'qoder-login', type: 'terminal', args: ['login'] })
  })

  it('omits unavailable capabilities instead of inventing them', () => {
    const summary = normalizeAcpV2Initialize({ info: { name: 'x', version: '1' } })
    expect(summary.agentCapabilities).toMatchObject({
      promptCapabilities: { image: false, embeddedContext: false },
      sessionCapabilities: { list: {} },
    })
    expect((summary.agentCapabilities as Record<string, unknown>).auth).toBeUndefined()
    expect((summary.agentCapabilities.sessionCapabilities as Record<string, unknown>).fork).toBeUndefined()
    expect(summary.protocolVersion).toBe(0)
  })

  it('maps only an explicit auth.logout object onto the v1 logout capability', () => {
    const summary = normalizeAcpV2Initialize({
      protocolVersion: 2,
      info: { name: 'x', version: '1' },
      capabilities: { auth: { logout: {} } },
    })
    expect((summary.agentCapabilities as Record<string, unknown>).auth).toEqual({ logout: {} })
  })
})

describe('normalizeAcpV2SessionResult + modesFromConfigOptions', () => {
  it('derives modes from the mode config option', () => {
    expect(modesFromConfigOptions(MODE_OPTIONS)).toEqual({
      currentModeId: 'default',
      availableModes: [{ id: 'default', name: 'Default' }, { id: 'yolo', name: 'Yolo' }],
    })
    expect(normalizeAcpV2SessionResult({ sessionId: 's1', configOptions: MODE_OPTIONS })).toEqual({
      sessionId: 's1',
      configOptions: MODE_OPTIONS,
      modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'yolo', name: 'Yolo' }] },
    })
  })

  it('stays undefined when no usable mode select exists', () => {
    expect(modesFromConfigOptions([{ configId: 'thinking', type: 'boolean', currentValue: true }])).toBeUndefined()
    expect(modesFromConfigOptions([{ configId: 'mode', type: 'select', currentValue: 'x', options: [] }])).toBeUndefined()
    expect(normalizeAcpV2SessionResult({ sessionId: 's1' })).toEqual({ sessionId: 's1' })
  })
})

describe('normalizeAcpV2Update', () => {
  it('classifies state, subagent, session_message and notice frames', () => {
    expect(normalizeAcpV2Update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 2 } }))
      .toEqual({ kind: 'state', state: 'idle', stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 2 } })
    expect(normalizeAcpV2Update({ sessionUpdate: 'subagent_update', sessionId: 'child-1', title: 'Audit', state: { state: 'running' } }))
      .toEqual({ kind: 'subagent', childSessionId: 'child-1', title: 'Audit', state: { state: 'running' } })
    expect(normalizeAcpV2Update({ sessionUpdate: 'subagent_update', sessionId: 'child-1', description: null }))
      .toEqual({ kind: 'subagent', childSessionId: 'child-1', description: '' })
    expect(normalizeAcpV2Update({ sessionUpdate: 'session_message', messageId: 'call-1', senderSessionId: 'root', recipientSessionId: 'child-1', content: [] }))
      .toMatchObject({ kind: 'sessionMessage', messageId: 'call-1', senderSessionId: 'root', recipientSessionId: 'child-1' })
    expect(normalizeAcpV2Update({ sessionUpdate: 'notice', severity: 'warning', title: 'Retrying', description: 'soon' }))
      .toEqual({ kind: 'notice', severity: 'warning', title: 'Retrying', description: 'soon' })
    expect(normalizeAcpV2Update({ sessionUpdate: 'subagent_update' })).toMatchObject({ kind: 'drop' })
  })

  it('maps v2 plan/message/tool shapes onto the v1 transcript vocabulary', () => {
    const plan = normalizeAcpV2Update({ sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'p', entries: [{ content: 'step', priority: 'high', status: 'pending' }] } })
    expect(plan).toEqual({ kind: 'update', update: { sessionUpdate: 'plan', entries: [{ content: 'step', priority: 'high', status: 'pending' }] } })
    expect(normalizeAcpV2Update({ sessionUpdate: 'plan_removed', planId: 'p' }))
      .toEqual({ kind: 'update', update: { sessionUpdate: 'plan', entries: [] } })
    expect(normalizeAcpV2Update({ sessionUpdate: 'agent_message', messageId: 'm1', content: [{ type: 'text', text: 'hello ' }, { type: 'text', text: 'world' }] }))
      .toEqual({ kind: 'update', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'hello world' } } })
    expect(normalizeAcpV2Update({ sessionUpdate: 'agent_thought', messageId: 'm1', content: [{ type: 'text', text: 'hmm' }] }))
      .toEqual({ kind: 'update', update: { sessionUpdate: 'agent_thought_chunk', messageId: 'm1', content: { type: 'text', text: 'hmm' } } })
  })

  it('projects a terminal bash result to readable text from rawOutput', () => {
    const out = normalizeAcpV2Update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      name: 'Bash',
      title: 'Bash: echo hi',
      kind: 'execute',
      rawInput: { command: 'echo hi' },
      rawOutput: { type: 'text', text: 'hi\n' },
      content: [{ type: 'terminal', terminalId: 'call-1' }],
      status: 'completed',
    })
    expect(out).toMatchObject({ kind: 'update' })
    if (out.kind !== 'update') throw new Error('expected update')
    expect(out.update.content).toEqual([{ type: 'content', content: { type: 'text', text: 'hi\n' } }])
    expect(out.update.rawOutput).toEqual({ type: 'text', text: 'hi\n' })
    // A non-terminal content array passes through untouched.
    const plain = { sessionUpdate: 'tool_call_update', toolCallId: 'c', content: [{ type: 'content', content: { type: 'text', text: 'x' } }] }
    expect(normalizeAcpV2Update(plain)).toEqual({ kind: 'update', update: plain })
  })

  it('drops full echoes/replay/suggestion frames, keeps replayed user chunks, and passes unknown kinds through', () => {
    for (const kind of ['user_message', 'replay_complete', 'prompt_suggestions_update']) {
      expect(normalizeAcpV2Update({ sessionUpdate: kind })).toMatchObject({ kind: 'drop' })
    }
    const userChunk = { sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'text', text: 'earlier prompt' } }
    expect(normalizeAcpV2Update(userChunk)).toEqual({ kind: 'update', update: userChunk })
    const unknown = { sessionUpdate: 'future_update', data: { x: 1 } }
    expect(normalizeAcpV2Update(unknown)).toEqual({ kind: 'update', update: unknown })
  })

  it('projects terminal snapshots/chunks and tool content chunks onto the owning tool call', () => {
    const output = Buffer.from('hello terminal\n', 'utf8').toString('base64')
    const snapshot = normalizeAcpV2Update({ sessionUpdate: 'terminal_update', terminalId: 'call-bash', output: { data: output }, exitStatus: { exitCode: 0 } })
    expect(snapshot).toMatchObject({ kind: 'update' })
    if (snapshot.kind !== 'update') throw new Error('expected update')
    expect(snapshot.update).toMatchObject({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-bash',
      rawOutput: 'hello terminal\n',
      content: [{ type: 'content', content: { type: 'text', text: 'hello terminal\n' } }],
    })
    expect((snapshot.update._meta as Record<string, unknown>)['dsh-ntr/terminal-exit']).toEqual({ exitCode: 0 })
    const commandOnly = normalizeAcpV2Update({ sessionUpdate: 'terminal_update', terminalId: 'call-bash', command: 'echo hi' })
    expect(commandOnly).toEqual({ kind: 'update', update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-bash', rawInput: { command: 'echo hi' } } })
    const silentExit = normalizeAcpV2Update({ sessionUpdate: 'terminal_update', terminalId: 'call-bash', output: { data: '' }, exitStatus: { exitCode: 0 } })
    expect(silentExit).toEqual({
      kind: 'update',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-bash', _meta: { 'dsh-ntr/terminal-exit': { exitCode: 0 } } },
    })
    const chunk = normalizeAcpV2Update({ sessionUpdate: 'terminal_output_chunk', terminalId: 'call-bash', data: Buffer.from('more').toString('base64') })
    expect(chunk).toMatchObject({ kind: 'update', update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-bash', rawOutput: 'more' } })
    const mapped = normalizeAcpV2Update(
      { sessionUpdate: 'terminal_output_chunk', terminalId: 'term-9', data: Buffer.from('mapped').toString('base64') },
      id => (id === 'term-9' ? 'bash-tool-1' : undefined),
    )
    expect(mapped).toMatchObject({ kind: 'update', update: { sessionUpdate: 'tool_call_update', toolCallId: 'bash-tool-1', rawOutput: 'mapped' } })
    expect(normalizeAcpV2Update({ sessionUpdate: 'terminal_update' })).toMatchObject({ kind: 'drop' })
    const contentChunk = normalizeAcpV2Update({ sessionUpdate: 'tool_call_content_chunk', toolCallId: 'call-1', content: { type: 'content', content: { type: 'text', text: 'x' } } })
    expect(contentChunk).toMatchObject({ kind: 'update', update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-1' } })
  })
})

describe('acpV2IdleOutcome', () => {
  it('passes normal stop reasons and usage through', () => {
    expect(acpV2IdleOutcome({ state: 'idle', stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 4 } }))
      .toEqual({ stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 4 } })
    expect(acpV2IdleOutcome({ state: 'idle', stopReason: 'cancelled' })).toEqual({ stopReason: 'cancelled' })
    expect(acpV2IdleOutcome({ state: 'idle' })).toEqual({ stopReason: 'end_turn' })
  })

  it('projects auth and rate-limit failures onto the refusal meta the bridge classifies', () => {
    const auth = acpV2IdleOutcome({
      state: 'idle',
      stopReason: 'error',
      error: { code: -32000, message: 'Qoder requires authentication. Sign in again.', data: { reason: 'auth_required', category: 'access', status: 401 } },
    })
    expect(auth.stopReason).toBe('refusal')
    const authDetail = JSON.parse((auth.meta as Record<string, string>)['codebuddy.ai/errorMessage']!)
    expect(authDetail.message).toContain('authentication')
    expect(authDetail.data).toMatchObject({ category: 'auth', statusCode: 401 })

    const quota = acpV2IdleOutcome({
      state: 'idle',
      stopReason: 'error',
      error: { code: -32603, message: 'Qoder is rate limiting requests (429).', data: { reason: 'rate_limited', category: 'limit', status: 429 } },
    })
    expect(quota.stopReason).toBe('refusal')
    const quotaDetail = JSON.parse((quota.meta as Record<string, string>)['codebuddy.ai/errorMessage']!)
    expect(quotaDetail.data).toMatchObject({ category: 'quota', statusCode: 429 })
  })

  it('turns other failures into a rejection carrying the agent message, and keeps a plain refusal text', () => {
    expect(acpV2IdleOutcome({
      state: 'idle',
      stopReason: 'error',
      error: { code: -32603, message: 'Qoder service returned 500.' },
    })).toMatchObject({ stopReason: 'error', failure: { message: 'Qoder service returned 500.', code: -32603 } })
    expect(acpV2IdleOutcome({ state: 'idle', stopReason: 'error' })).toMatchObject({ failure: { message: 'The agent reported the turn failed' } })
    const refusal = acpV2IdleOutcome({ state: 'idle', stopReason: 'refusal', error: { message: 'I cannot help with that.' } })
    expect(refusal.stopReason).toBe('refusal')
    expect(JSON.parse((refusal.meta as Record<string, string>)['codebuddy.ai/errorMessage']!).message).toBe('I cannot help with that.')
    // A string error without stopReason is still a failure, not a clean end_turn.
    expect(acpV2IdleOutcome({ state: 'idle', error: 'boom' })).toMatchObject({ failure: { message: 'boom' } })
    // A generic -32000 that names a non-auth reason is not misclassified as auth.
    expect(acpV2IdleOutcome({ state: 'idle', stopReason: 'error', error: { code: -32000, message: 'server exploded', data: { reason: 'server_error' } } }))
      .toMatchObject({ stopReason: 'error', failure: { message: 'server exploded', code: -32000 } })
    // Bare -32000 remains the adapter's AUTH_REQUIRED_CODE.
    const bareAuth = acpV2IdleOutcome({ state: 'idle', stopReason: 'error', error: { code: -32000, message: 'login expired' } })
    expect(bareAuth.stopReason).toBe('refusal')
    expect(JSON.parse((bareAuth.meta as Record<string, string>)['codebuddy.ai/errorMessage']!).data).toMatchObject({ category: 'auth' })
  })
})

describe('normalizeAcpV2PermissionRequest', () => {
  it('projects a command subject onto a v1 tool call', () => {
    const req = normalizeAcpV2PermissionRequest({
      sessionId: 'child-1',
      title: 'Allow running command: echo hi',
      subject: { type: 'command', command: 'echo hi', cwd: 'M:/repo', toolCallId: 'perm-1' },
      options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
    })
    expect(req).toBeDefined()
    expect(req?.sessionId).toBe('child-1')
    expect(req?.toolCall).toMatchObject({
      toolCallId: 'perm-1',
      name: 'Bash',
      kind: 'execute',
      title: 'Allow running command: echo hi',
      rawInput: { command: 'echo hi', cwd: 'M:/repo' },
    })
    expect(req?.options.map(option => option.optionId)).toEqual(['allow-once', 'deny'])
  })

  it('projects a tool_call subject and invents neither title nor id when the wire lacks them', () => {
    const req = normalizeAcpV2PermissionRequest({
      sessionId: 'root',
      title: 'Approve edit',
      subject: {
        type: 'tool_call',
        toolCall: { toolCallId: 'perm-2', name: 'Edit', kind: 'edit', title: 'Edit src/a.ts', rawInput: { file_path: 'src/a.ts' } },
      },
      options: [],
    })
    expect(req?.toolCall).toMatchObject({ toolCallId: 'perm-2', name: 'Edit', kind: 'edit', title: 'Edit src/a.ts' })
    expect(normalizeAcpV2PermissionRequest({})).toBeUndefined()
    expect(normalizeAcpV2PermissionRequest({ sessionId: 's' })).toMatchObject({
      sessionId: 's',
      toolCall: { toolCallId: 'acp-v2:s', kind: 'other' },
    })
  })
})

describe('isAcpV2OnlyFailure', () => {
  it('recognizes v2-only rejections from the v1 handshake/session phases', () => {
    expect(isAcpV2OnlyFailure(
      { code: -32601, message: 'qoder-agent-acp serves sessions over ACP v2 only; unsupported v1 method: session/new' },
      'session-new',
    )).toBe(true)
    expect(isAcpV2OnlyFailure(
      { code: -32600, message: 'unsupported ACP protocol version 1; this endpoint supports ACP protocol version 2' },
      'initialize',
    )).toBe(true)
    expect(isAcpV2OnlyFailure({ code: -32601, message: 'Method not found' }, 'session-new')).toBe(true)
    expect(isAcpV2OnlyFailure({ code: -32601, message: 'Method not found' }, 'session-load')).toBe(true)
    expect(isAcpV2OnlyFailure({ error: { code: -32601, message: 'serves sessions over ACP v2 only' } }, 'session-new')).toBe(true)
    expect(isAcpV2OnlyFailure({ code: -32603, message: 'Qoder requires authentication' }, 'session-new')).toBe(false)
    expect(isAcpV2OnlyFailure(new Error('Method not found'), 'session-new')).toBe(false)
    // Inner probe/admin calls only upgrade on explicit v2 wording, never bare -32601.
    expect(isAcpV2OnlyFailure({ code: -32601, message: 'Method not found' }, 'probe')).toBe(false)
    expect(isAcpV2OnlyFailure({ code: -32601, message: 'Method not found' }, 'admin')).toBe(false)
    expect(isAcpV2OnlyFailure({ code: -32601, message: 'ACP v2 only' }, 'probe')).toBe(true)
  })
})

describe('ACP v2 launch extraction and child markers', () => {
  it('recognizes Agent/Task launch calls and ignores ordinary tool calls', () => {
    expect(acpV2LaunchInfoOf({
      toolCallId: 'launch-1',
      name: 'Agent',
      title: 'Agent: Audit',
      rawInput: { description: 'Audit', prompt: 'Look', subagent_type: 'general-purpose' },
      status: 'in_progress',
    })).toMatchObject({ toolCallId: 'launch-1', type: 'general-purpose', description: 'Audit', background: false })
    expect(acpV2LaunchInfoOf({ toolCallId: 't', name: 'Read', rawInput: { file_path: 'a' } })).toBeUndefined()
    expect(acpV2LaunchInfoOf({ toolCallId: 't', title: 'Bash' })).toBeUndefined()
    expect(acpV2LaunchInfoOf({ name: 'Agent' })).toBeUndefined()
  })

  it('marks projected child updates so the main transcript filters them and detail finds them', () => {
    const marked = withAcpV2ChildMarker({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' }, _meta: { keep: true } }, 'launch-1', 'child-1')
    expect(isChildSessionUpdate(marked)).toBe(true)
    expect(subagentParentToolCallIdOf(marked)).toBe('launch-1')
    expect(acpV2ChildSessionIdOf(marked)).toBe('child-1')
    expect(isAcpV2ProjectedUpdate(marked)).toBe(true)
    expect((marked._meta as Record<string, unknown>).keep).toBe(true)
    expect((marked._meta as Record<string, unknown>)[ACP_V2_PARENT_CALL_META_KEY]).toBe('launch-1')
    expect((marked._meta as Record<string, unknown>)[ACP_V2_CHILD_SESSION_META_KEY]).toBe('child-1')

    const state = withAcpV2ChildSessionMarker({ sessionUpdate: 'state_update', state: 'running' }, 'child-1')
    expect(isChildSessionUpdate(state)).toBe(false)
    expect(acpV2ChildSessionIdOf(state)).toBe('child-1')
    expect(isAcpV2ProjectedUpdate(state)).toBe(true)
    expect(subagentParentToolCallIdOf({ _meta: { 'codebuddy.ai/parentToolCallId': 'cb' } })).toBe('cb')
    expect(subagentParentToolCallIdOf({})).toBeUndefined()
  })

  it('extracts text from v2 content shapes', () => {
    expect(acpV2ContentText({ type: 'text', text: 'a' })).toBe('a')
    expect(acpV2ContentText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }])).toBe('ab')
    expect(acpV2ContentText('raw')).toBe('raw')
    expect(acpV2ContentText(null)).toBe('')
  })

  it('adds the v2 stdio discriminator to v1-shaped MCP server entries', () => {
    expect(toAcpV2McpServers([
      { name: 'local', command: 'node', args: ['srv.js'], env: [{ name: 'A', value: '1' }] },
      { type: 'http', name: 'remote', url: 'https://example.test/mcp', headers: [] },
      { type: 'sse', name: 'legacy', url: 'https://example.test/sse', headers: [] },
      { name: 'already', type: 'stdio', command: 'x' },
    ])).toEqual([
      { type: 'stdio', name: 'local', command: 'node', args: ['srv.js'], env: [{ name: 'A', value: '1' }] },
      { type: 'http', name: 'remote', url: 'https://example.test/mcp', headers: [] },
      { type: 'sse', name: 'legacy', url: 'https://example.test/sse', headers: [] },
      { name: 'already', type: 'stdio', command: 'x' },
    ])
    expect(toAcpV2McpServers(undefined)).toEqual([])
    expect(toAcpV2McpServers('bad')).toEqual([])
  })
})
