// Scripted ACP v2 agent for bridge integration tests (raw newline-delimited JSON-RPC).
// Reproduces the qoder-agent-acp wire shape the v2 facade targets: acknowledge
// session/prompt immediately, stream updates, end on state_update idle, and
// route native subagent work through subagent_update / session_message + child
// session ids.
import { createInterface } from 'node:readline'

const v2Only = process.argv.includes('--v2-only')
let v1Compat = false

const send = message => { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n') }
const notify = (method, params) => send({ method, params })
const respond = (id, result) => send({ id, result })
const respondError = (id, code, message) => send({ id, error: { code, message } })

function configOptions(session) {
  return [
    { configId: 'model', name: 'Model', category: 'model', type: 'select', currentValue: session.model,
      options: [{ value: 'alpha', name: 'Alpha' }, { value: 'beta', name: 'Beta' }] },
    { configId: 'effort', name: 'Reasoning Effort', category: 'thought_level', type: 'select', currentValue: session.effort,
      options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
    { configId: 'mode', name: 'Permission mode', category: 'mode', type: 'select', currentValue: session.mode,
      options: [{ value: 'default', name: 'Default' }, { value: 'yolo', name: 'Yolo' }] },
    { configId: 'thinking', name: 'Thinking', category: 'model_config', type: 'boolean', currentValue: session.thinking },
  ]
}

let sessionSeq = 0
const sessions = new Map()
const activePrompts = new Map()
const pendingAgentRequests = new Map()
let agentRequestSeq = 0

function newSession() {
  const sessionId = `ses-v2-${++sessionSeq}`
  const session = { sessionId, model: 'alpha', effort: 'high', mode: 'default', thinking: true }
  sessions.set(sessionId, session)
  return session
}

function askPermission(params) {
  const id = `agent-req-${++agentRequestSeq}`
  const response = new Promise(resolve => {
    pendingAgentRequests.set(id, resolve)
    send({ id, method: 'session/request_permission', params })
  })
  return { id, response }
}

function promptText(params) {
  return (Array.isArray(params.prompt) ? params.prompt : [])
    .map(block => (block && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join('')
}

function emitRoot(sessionId, update) {
  notify('session/update', { sessionId, update })
}
function emitChild(sessionId, update) {
  notify('session/update', { sessionId, update })
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function runPrompt(session, text) {
  const root = session.sessionId
  const child = `child-${root}`
  emitRoot(root, { sessionUpdate: 'user_message', messageId: 'u-1', content: [{ type: 'text', text }] })
  emitRoot(root, { sessionUpdate: 'state_update', state: 'running' })
  if (text.includes('SLOW')) {
    emitRoot(root, { sessionUpdate: 'agent_message_chunk', messageId: 'm-slow', content: { type: 'text', text: 'WORKING' } })
    await new Promise(resolve => {
      activePrompts.set(root, () => {
        activePrompts.delete(root)
        emitRoot(root, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'cancelled' })
        resolve()
      })
    })
    return
  }
  if (text.includes('AUTHFAIL')) {
    await sleep(5)
    emitRoot(root, {
      sessionUpdate: 'state_update', state: 'idle', stopReason: 'error',
      error: { code: -32000, message: 'Qoder requires authentication. Sign in again.', data: { reason: 'auth_required', category: 'access', status: 401 } },
    })
    return
  }
  if (text.includes('QUOTA')) {
    await sleep(5)
    emitRoot(root, {
      sessionUpdate: 'state_update', state: 'idle', stopReason: 'error',
      error: { code: -32603, message: 'Qoder is rate limiting requests (429).', data: { reason: 'rate_limited', category: 'limit', status: 429 } },
    })
    return
  }
  if (text.includes('ASK_CANCEL')) {
    const asked = askPermission({
      sessionId: root,
      title: 'Approve edit',
      subject: { type: 'tool_call', toolCall: { toolCallId: 'perm-cancel', name: 'Write', kind: 'edit', title: 'Write note.txt', rawInput: { file_path: 'note.txt' } } },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    })
    await sleep(40)
    // Agent-initiated withdrawal of its own inbound request (ACP JSON-RPC cancellation).
    notify('$/cancel_request', { requestId: asked.id })
    const response = await asked.response
    const outcome = response && response.outcome ? response.outcome.outcome : 'missing'
    emitRoot(root, { sessionUpdate: 'agent_message_chunk', messageId: 'm-cancel', content: { type: 'text', text: `PERMCANCEL:${outcome}` } })
    emitRoot(root, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
    return
  }
  if (text.includes('ASK')) {
    const asked = askPermission({
      sessionId: root,
      title: 'Allow running command: echo hi',
      subject: { type: 'command', command: 'echo hi', cwd: process.cwd(), toolCallId: 'perm-1' },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    })
    // While the human has not answered, the connection must keep reading:
    // this notice and text frame prove the v2 reader is not blocked.
    emitRoot(root, { sessionUpdate: 'notice', severity: 'info', title: 'ASK-PENDING-NOTICE', description: 'still reading' })
    emitRoot(root, { sessionUpdate: 'agent_message_chunk', messageId: 'm-ask-wait', content: { type: 'text', text: 'ASK-WAITING' } })
    const response = await asked.response
    const outcome = response && response.outcome ? response.outcome.outcome : 'missing'
    emitRoot(root, { sessionUpdate: 'agent_message_chunk', messageId: 'm-ask', content: { type: 'text', text: `PERM:${outcome}` } })
    emitRoot(root, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
    return
  }
  if (text.includes('FORM')) {
    const id = `agent-req-${++agentRequestSeq}`
    const response = new Promise(resolve => {
      pendingAgentRequests.set(id, resolve)
      send({
        id, method: 'elicitation/create',
        params: {
          mode: 'form', sessionId: root, message: 'Which color?', title: 'Pick a color',
          requestedSchema: {
            type: 'object', required: ['color'],
            properties: { color: { type: 'string', title: 'Color', enum: ['red', 'blue'] } },
          },
        },
      })
    })
    const answer = await response
    emitRoot(root, {
      sessionUpdate: 'agent_message_chunk', messageId: 'm-form',
      content: { type: 'text', text: `FORM:${answer?.action ?? 'missing'}:${answer?.content?.color ?? ''}` },
    })
    emitRoot(root, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
    return
  }
  if (text.includes('SUBAGENT_BACKGROUND')) {
    const launchId = 'launch-bg'
    emitRoot(root, {
      sessionUpdate: 'tool_call_update', toolCallId: launchId, name: 'Agent', kind: 'think',
      title: 'Agent: Background worker', rawInput: { description: 'Background worker', prompt: 'Work in background', subagent_type: 'general-purpose' },
      status: 'in_progress',
    })
    emitRoot(root, {
      sessionUpdate: 'subagent_update', sessionId: child, title: 'Background worker', description: 'background',
      state: { state: 'running' },
    })
    emitRoot(root, {
      sessionUpdate: 'session_message', messageId: launchId, senderSessionId: root, recipientSessionId: child,
      recipientMessageId: launchId, content: [{ type: 'text', text: 'Work in background' }],
    })
    emitChild(child, { sessionUpdate: 'state_update', state: 'running' })
    // qoder-agent-acp acknowledges a background launch at once: completed, no
    // content, while the child keeps running. run_in_background may be absent
    // from rawInput when the SDK reports async_launched.
    emitRoot(root, {
      sessionUpdate: 'tool_call_update', toolCallId: launchId, status: 'completed', capabilities: { cancel: null },
    })
    // Child work that arrives AFTER the early ack must still be counted; a row
    // wrongly terminalized by the ack would drop this tool call entirely.
    emitChild(child, {
      sessionUpdate: 'tool_call_update', toolCallId: 'bg-tool', name: 'Read', kind: 'read',
      title: 'Background read', rawInput: { file_path: 'package.json' }, status: 'in_progress',
    })
    setTimeout(() => {
      emitChild(child, { sessionUpdate: 'tool_call_update', toolCallId: 'bg-tool', status: 'completed' })
      emitChild(child, { sessionUpdate: 'agent_message_chunk', messageId: 'child-bg-msg', content: { type: 'text', text: 'BG-CHILD-TEXT' } })
      emitRoot(root, {
        sessionUpdate: 'session_message', messageId: `${launchId}:reply`, senderSessionId: child, recipientSessionId: root,
        senderMessageId: `${launchId}:reply`, content: [{ type: 'text', text: 'BG-FINAL' }],
      })
      emitChild(child, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
      emitRoot(root, {
        sessionUpdate: 'tool_call_update', toolCallId: launchId, status: 'completed', capabilities: { cancel: null },
        content: [{ type: 'content', content: { type: 'text', text: 'BG-FINAL' } }],
      })
      emitRoot(root, {
        sessionUpdate: 'subagent_update', sessionId: child, title: 'Background worker',
        state: { state: 'idle', stopReason: 'end_turn' },
      })
    }, 500)
  }
  if (text.includes('SUBAGENT_LATE_REPLY')) {
    const launchId = 'launch-late'
    emitRoot(root, {
      sessionUpdate: 'tool_call_update', toolCallId: launchId, name: 'Agent', kind: 'think',
      title: 'Agent: Late reply', rawInput: { description: 'Late reply', prompt: 'Say late', subagent_type: 'general-purpose' },
      status: 'in_progress',
    })
    emitRoot(root, {
      sessionUpdate: 'subagent_update', sessionId: child, title: 'Late reply', state: { state: 'running' },
    })
    emitRoot(root, {
      sessionUpdate: 'session_message', messageId: launchId, senderSessionId: root, recipientSessionId: child,
      recipientMessageId: launchId, content: [{ type: 'text', text: 'Say late' }],
    })
    emitChild(child, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
    // Child idle first, then the mirrored reply: the row is already terminal
    // when the synthesized text chunk arrives and must still count its text.
    emitRoot(root, {
      sessionUpdate: 'session_message', messageId: `${launchId}:reply`, senderSessionId: child, recipientSessionId: root,
      senderMessageId: `${launchId}:reply`, content: [{ type: 'text', text: 'LATE-CHILD-REPLY' }],
    })
    emitRoot(root, {
      sessionUpdate: 'tool_call_update', toolCallId: launchId, status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'LATE-CHILD-REPLY' } }],
    })
    emitRoot(root, {
      sessionUpdate: 'subagent_update', sessionId: child, title: 'Late reply',
      state: { state: 'idle', stopReason: 'end_turn' },
    })
  }
  if (text.includes('SUBAGENT') && !text.includes('SUBAGENT_TEXTONLY') && !text.includes('SUBAGENT_BACKGROUND') && !text.includes('SUBAGENT_LATE_REPLY')) {
    const launchId = 'launch-1'
    emitRoot(root, {
      sessionUpdate: 'tool_call_update', toolCallId: launchId, name: 'Agent', kind: 'think',
      title: 'Agent: Audit the repo', rawInput: { description: 'Audit the repo', prompt: 'Inspect things', subagent_type: 'general-purpose' },
      status: 'in_progress',
    })
    emitRoot(root, {
      sessionUpdate: 'subagent_update', sessionId: child, title: 'Audit the repo', description: 'general-purpose',
      capabilities: { cancel: {} }, state: { state: 'running' },
    })
    emitChild(child, { sessionUpdate: 'state_update', state: 'running' })
    emitRoot(root, {
      sessionUpdate: 'session_message', messageId: launchId, senderSessionId: root, recipientSessionId: child,
      recipientMessageId: launchId, content: [{ type: 'text', text: 'Inspect things' }],
    })
    emitChild(child, {
      sessionUpdate: 'agent_thought_chunk', messageId: 'child-thought-1', content: { type: 'text', text: 'child thinking' },
    })
    emitChild(child, {
      sessionUpdate: 'agent_message_chunk', messageId: 'child-msg-1', content: { type: 'text', text: 'CHILD-SECRET-TEXT' },
    })
    emitChild(child, {
      sessionUpdate: 'tool_call_update', toolCallId: 'child-tool-1', name: 'Read', kind: 'read',
      title: 'Read package.json', rawInput: { file_path: 'package.json' }, status: 'in_progress',
    })
    emitChild(child, {
      sessionUpdate: 'tool_call_update', toolCallId: 'child-tool-1', status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: '{"name":"x"}' } }],
    })
    emitChild(child, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
    emitRoot(root, {
      sessionUpdate: 'session_message', messageId: `${launchId}:reply`, senderSessionId: child, recipientSessionId: root,
      senderMessageId: `${launchId}:reply`, content: [{ type: 'text', text: 'CHILD-FINAL' }],
    })
    emitRoot(root, {
      sessionUpdate: 'tool_call_update', toolCallId: launchId, status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'CHILD-FINAL' } }],
    })
    emitRoot(root, {
      sessionUpdate: 'subagent_update', sessionId: child, title: 'Audit the repo',
      state: { state: 'idle', stopReason: 'end_turn' },
    })
  }
  if (text.includes('NOTICE')) {
    emitRoot(root, { sessionUpdate: 'notice', severity: 'warning', title: 'Qoder is retrying', description: 'Retry 1 of 3 in 1s.' })
  }
  if (text.includes('SUBAGENT_TEXTONLY')) {
    const launchId = 'launch-2'
    emitRoot(root, {
      sessionUpdate: 'tool_call_update', toolCallId: launchId, name: 'Agent', kind: 'think',
      title: 'Agent: Silent worker', rawInput: { description: 'Silent worker', prompt: 'Say hi', subagent_type: 'general-purpose' },
      status: 'in_progress',
    })
    emitRoot(root, {
      sessionUpdate: 'subagent_update', sessionId: child, title: 'Silent worker',
      state: { state: 'running' },
    })
    emitRoot(root, {
      sessionUpdate: 'session_message', messageId: launchId, senderSessionId: root, recipientSessionId: child,
      recipientMessageId: launchId, content: [{ type: 'text', text: 'Say hi' }],
    })
    emitRoot(root, {
      sessionUpdate: 'session_message', messageId: `${launchId}:reply`, senderSessionId: child, recipientSessionId: root,
      senderMessageId: `${launchId}:reply`, content: [{ type: 'text', text: 'CHILD-ONLY-REPLY' }],
    })
    emitChild(child, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
    emitRoot(root, {
      sessionUpdate: 'tool_call_update', toolCallId: launchId, status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'CHILD-ONLY-REPLY' } }],
    })
    emitRoot(root, {
      sessionUpdate: 'subagent_update', sessionId: child, title: 'Silent worker',
      state: { state: 'idle', stopReason: 'end_turn' },
    })
  }
  if (text.includes('TERMINAL')) {
    const callId = 'bash-call'
    emitRoot(root, {
      sessionUpdate: 'tool_call_update', toolCallId: callId, name: 'Bash', kind: 'execute',
      title: 'Bash: echo hi', rawInput: { command: 'echo hi' }, content: [{ type: 'terminal', terminalId: 'term-9' }],
      status: 'in_progress',
    })
    emitRoot(root, {
      sessionUpdate: 'terminal_update', terminalId: 'term-9', command: 'echo hi',
      output: { data: Buffer.from('hi from terminal\n').toString('base64') }, exitStatus: { exitCode: 0 },
    })
    emitRoot(root, {
      sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'completed',
      content: [{ type: 'terminal', terminalId: 'term-9' }], rawOutput: [{ type: 'text', text: 'hi from terminal\n' }],
    })
  }
  if (text.includes('PLAN')) {
    emitRoot(root, { sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'plan-1', entries: [{ content: 'first step', priority: 'high', status: 'pending' }] } })
  }
  await sleep(10)
  emitRoot(root, {
    sessionUpdate: 'agent_message_chunk', messageId: 'm-root-1',
    content: { type: 'text', text: `V2:${text} mode=${session.mode} model=${session.model}` },
  })
  emitRoot(root, { sessionUpdate: 'usage_update', used: 12, size: 100 })
  emitRoot(root, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 } })
}

const rl = createInterface({ input: process.stdin })
rl.on('line', line => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.method && message.id !== undefined) {
    const { id, method, params } = message
    if (v1Compat && method !== 'initialize') {
      // qoder-agent-acp's v1 compatibility shim: handshake only; sessions live on ACP v2.
      respondError(id, -32601, `mock-agent-v2 serves sessions over ACP v2 only; unsupported v1 method: ${method}`)
      return
    }
    switch (method) {
      case 'initialize': {
        if (params?.protocolVersion === 1) {
          if (v2Only) {
            respondError(id, -32600, 'unsupported ACP protocol version 1; this endpoint supports ACP protocol version 2')
            return
          }
          v1Compat = true
          respond(id, {
            protocolVersion: 1,
            agentInfo: { name: 'mock-v2', title: 'Mock ACP v2', version: '1.0.0' },
            authMethods: params?.clientCapabilities?.auth?.terminal
              ? [{ type: 'terminal', id: 'mock-login', name: 'Sign in to Mock', args: ['login'] }]
              : [],
          })
          return
        }
        v1Compat = false
        const terminal = params?.capabilities?.auth?.terminal !== undefined
        respond(id, {
          protocolVersion: 2,
          info: { name: 'mock-v2', title: 'Mock ACP v2', version: '1.0.0' },
          capabilities: {
            session: { prompt: { image: {}, embeddedContext: {} }, fork: {}, delete: {}, mcp: { http: {} } },
            auth: { status: {} },
          },
          ...(terminal ? { authMethods: [{ type: 'terminal', methodId: 'mock-login', name: 'Sign in to Mock', args: ['login'] }] } : {}),
        })
        return
      }
      case 'session/new': {
        const session = newSession()
        respond(id, { sessionId: session.sessionId, configOptions: configOptions(session) })
        return
      }
      case 'session/resume': {
        // The real adapter persists sessions on disk and survives the release
        // process restart; this mock process is stateless across spawns, so a
        // resumed session is re-registered with its defaults instead of 404.
        let session = sessions.get(params.sessionId)
        if (!session) {
          session = { sessionId: params.sessionId, model: 'alpha', effort: 'high', mode: 'default', thinking: true }
          sessions.set(params.sessionId, session)
        }
        // Replay frames arrive BEFORE the resume response (the real adapter's
        // session/load contract too).
        emitRoot(params.sessionId, { sessionUpdate: 'user_message_chunk', messageId: 'replay-u1', content: { type: 'text', text: 'REPLAYED-USER-PROMPT' } })
        emitRoot(params.sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'replay-1', content: { type: 'text', text: `REPLAYED:${params.sessionId}` } })
        emitRoot(params.sessionId, { sessionUpdate: 'replay_complete' })
        respond(id, { configOptions: configOptions(session) })
        return
      }
      case 'session/fork': {
        const session = newSession()
        respond(id, { sessionId: session.sessionId, configOptions: configOptions(session) })
        return
      }
      case 'session/list':
        respond(id, { sessions: [...sessions.values()].map(session => ({ sessionId: session.sessionId, cwd: process.cwd(), title: 'mock' })) })
        return
      case 'session/delete':
      case 'session/close':
        sessions.delete(params.sessionId)
        respond(id, {})
        return
      case 'session/set_config_option': {
        const session = sessions.get(params.sessionId)
        if (!session) { respondError(id, -32000, 'session not found'); return }
        if (params.configId === 'model') session.model = String(params.value)
        else if (params.configId === 'effort') session.effort = String(params.value)
        else if (params.configId === 'mode') session.mode = String(params.value)
        else if (params.configId === 'thinking' && params.type === 'boolean') session.thinking = params.value === true
        respond(id, { configOptions: configOptions(session) })
        return
      }
      case 'session/prompt': {
        const session = sessions.get(params.sessionId)
        if (!session) { respondError(id, -32000, 'session not found'); return }
        respond(id, { messageId: `prompt-${Date.now()}` })
        const text = promptText(params)
        void runPrompt(session, text)
        return
      }
      case 'auth/login':
      case 'auth/logout':
        respond(id, {})
        return
      default:
        respondError(id, -32601, `Method not found: ${method}`)
    }
    return
  }
  if (message.method === 'session/cancel') {
    const cancel = activePrompts.get(message.params?.sessionId)
    if (cancel) cancel()
    return
  }
  if (message.id !== undefined && pendingAgentRequests.has(message.id)) {
    const resolve = pendingAgentRequests.get(message.id)
    pendingAgentRequests.delete(message.id)
    resolve(message.result)
  }
})
