#!/usr/bin/env node
/**
 * ACP stdio agent reproducing Antigravity CLI (`agy acp`)'s exact
 * `update_steps` tool-call wire shape (`tool_call` -> `tool_call_update`
 * with `title: 'Run update_steps'`, `_meta.toolName: 'update_steps'`, and
 * `rawInput: { steps: [...] }`, WITHOUT standard `sessionUpdate: 'plan'`).
 */

import { Writable, Readable } from 'node:stream'
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'

let counter = 0
const sessions = new Map()

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const app = agent({ name: 'antigravity-e2e' })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: { loadSession: true },
    agentInfo: { name: 'agy', title: 'Antigravity CLI', version: '1.5.25' },
    authMethods: [],
  }))
  .onRequest(methods.agent.session.new, () => {
    const sessionId = `agy-sess-${String(++counter)}`
    sessions.set(sessionId, { modeId: 'default', model: 'gemini-3-flash' })
    return {
      sessionId,
      modes: {
        currentModeId: 'default',
        availableModes: [
          { id: 'default', name: 'Default' },
          { id: 'plan', name: 'Plan' },
          { id: 'auto', name: 'Auto' },
        ],
      },
      configOptions: [
        {
          configId: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'gemini-3-flash',
          options: [{ value: 'gemini-3-flash', name: 'Gemini 3 Flash' }],
        },
      ],
    }
  })
  .onRequest(methods.agent.session.load, ctx => ({
    modes: {
      currentModeId: sessions.get(ctx.params.sessionId)?.modeId ?? 'default',
      availableModes: [
        { id: 'default', name: 'Default' },
        { id: 'plan', name: 'Plan' },
        { id: 'auto', name: 'Auto' },
      ],
    },
  }))
  .onRequest(methods.agent.session.setMode, ctx => {
    const state = sessions.get(ctx.params.sessionId)
    if (state !== undefined) state.modeId = ctx.params.modeId
    return {}
  })
  .onRequest(methods.agent.session.prompt, async ctx => {
    const sessionId = ctx.params.sessionId
    const send = update => ctx.client.notify(methods.client.session.update, { sessionId, update })

    await send({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'Planning repository inspection and verification steps…' },
    })

    // First update_steps call: announces without rawInput, then delivers steps in tool_call_update.
    await send({
      sessionUpdate: 'tool_call',
      toolCallId: 'agy_steps_1',
      title: 'Run update_steps',
      kind: 'other',
      status: 'pending',
      _meta: { toolName: 'update_steps' },
    })
    await sleep(40)
    await send({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'agy_steps_1',
      status: 'completed',
      rawInput: {
        steps: [
          { title: 'Inspect workspace structure', status: 'in_progress' },
          { title: 'Check protocol normalization', status: 'pending' },
          { title: 'Verify plan dock rendering', status: 'pending' },
          { title: 'Optional legacy cleanup', status: 'skipped' },
        ],
      },
      content: [{ type: 'content', content: { type: 'text', text: 'Updated 4 steps' } }],
    })
    await sleep(40)

    await send({
      sessionUpdate: 'tool_call',
      toolCallId: 'agy_read_1',
      title: 'Read README.md',
      kind: 'read',
      status: 'in_progress',
      rawInput: { path: 'README.md' },
    })
    await sleep(40)
    await send({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'agy_read_1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: '# Workspace README' } }],
    })
    await sleep(40)

    // Second update_steps call: advances step progress (`done`, `in_progress`, `pending`, `skipped`).
    await send({
      sessionUpdate: 'tool_call',
      toolCallId: 'agy_steps_2',
      title: 'Run update_steps',
      kind: 'other',
      status: 'completed',
      _meta: { toolName: 'update_steps' },
      rawInput: {
        steps: [
          { title: 'Inspect workspace structure', status: 'done' },
          { title: 'Check protocol normalization', status: 'done' },
          { title: 'Verify plan dock rendering', status: 'in_progress' },
          { title: 'Optional legacy cleanup', status: 'skipped' },
        ],
      },
      content: [{ type: 'content', content: { type: 'text', text: 'Updated 4 steps' } }],
    })
    await sleep(40)

    await send({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'agy-msg-1',
      content: {
        type: 'text',
        text: 'Antigravity `update_steps` progress has been updated and synced to the plan dock.',
      },
    })
    await send({ sessionUpdate: 'usage_update', used: 420, size: 100000 })
    return { stopReason: 'end_turn' }
  })

const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin))
app.connect(stream)
