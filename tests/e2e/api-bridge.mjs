/**
 * Local protocol bridge translating OpenAI Responses API (`/v1/responses`) and
 * Anthropic Messages API (`/v1/messages`) to OpenAI Chat Completions
 * (`${targetBaseUrl}/v1/chat/completions`) for E2E testing built-in ACP
 * agents (`codex-acp`, `claude-agent-acp`) against the configured NewAPI model.
 */

import { createServer } from 'node:http'

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function writeSse(res, eventName, data) {
  if (eventName !== undefined) res.write(`event: ${eventName}\n`)
  res.write(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`)
}

function responsesInputToMessages(body) {
  const messages = []
  if (typeof body.instructions === 'string' && body.instructions.trim() !== '') {
    messages.push({ role: 'system', content: body.instructions })
  }
  const input = Array.isArray(body.input)
    ? body.input
    : typeof body.input === 'string'
      ? [{ role: 'user', content: body.input }]
      : []

  for (const item of input) {
    if (!item || typeof item !== 'object') continue
    if (item.type === 'function_call') {
      messages.push({
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: String(item.call_id ?? item.id ?? `call_${messages.length}`),
          type: 'function',
          function: {
            name: String(item.name ?? ''),
            arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}),
          },
        }],
      })
      continue
    }
    if (item.type === 'function_call_output') {
      messages.push({
        role: 'tool',
        tool_call_id: String(item.call_id ?? ''),
        content: typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? ''),
      })
      continue
    }
    const role = item.role === 'developer' ? 'system' : (item.role ?? 'user')
    let text = ''
    if (typeof item.content === 'string') {
      text = item.content
    } else if (Array.isArray(item.content)) {
      text = item.content
        .map(part => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
        .filter(Boolean)
        .join('\n')
    }
    if (text !== '') messages.push({ role, content: text })
  }
  return messages
}

function responsesToolsToChat(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  const out = []
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object') continue
    if (tool.type === 'function') {
      const fn = tool.function ?? tool
      if (typeof fn.name === 'string') {
        out.push({
          type: 'function',
          function: {
            name: fn.name,
            description: fn.description ?? '',
            parameters: fn.parameters ?? { type: 'object', properties: {} },
          },
        })
      }
    }
  }
  return out.length > 0 ? out : undefined
}

function anthropicToChatMessages(body) {
  const messages = []
  if (typeof body.system === 'string' && body.system.trim() !== '') {
    messages.push({ role: 'system', content: body.system })
  } else if (Array.isArray(body.system)) {
    const sys = body.system.map(p => (typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n')
    if (sys !== '') messages.push({ role: 'system', content: sys })
  }

  for (const msg of Array.isArray(body.messages) ? body.messages : []) {
    if (!msg || typeof msg !== 'object') continue
    if (typeof msg.content === 'string') {
      messages.push({ role: msg.role ?? 'user', content: msg.content })
      continue
    }
    if (!Array.isArray(msg.content)) continue
    if (msg.role === 'assistant') {
      const textParts = []
      const toolCalls = []
      for (const block of msg.content) {
        if (block?.type === 'text' && typeof block.text === 'string') textParts.push(block.text)
        else if (block?.type === 'tool_use') {
          toolCalls.push({
            id: String(block.id ?? `toolu_${toolCalls.length}`),
            type: 'function',
            function: { name: String(block.name ?? ''), arguments: JSON.stringify(block.input ?? {}) },
          })
        }
      }
      messages.push({
        role: 'assistant',
        content: textParts.length > 0 ? textParts.join('\n') : null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      })
      continue
    }
    const userText = []
    for (const block of msg.content) {
      if (block?.type === 'tool_result') {
        const content = typeof block.content === 'string'
          ? block.content
          : Array.isArray(block.content)
            ? block.content.map(c => (typeof c?.text === 'string' ? c.text : JSON.stringify(c))).join('\n')
            : JSON.stringify(block.content ?? '')
        messages.push({ role: 'tool', tool_call_id: String(block.tool_use_id ?? ''), content })
      } else if (block?.type === 'text' && typeof block.text === 'string') {
        userText.push(block.text)
      }
    }
    if (userText.length > 0) messages.push({ role: msg.role ?? 'user', content: userText.join('\n') })
  }
  return messages
}

function anthropicToolsToChat(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  const out = []
  for (const tool of tools) {
    if (!tool || typeof tool.name !== 'string') continue
    out.push({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description ?? '',
        parameters: tool.input_schema ?? { type: 'object', properties: {} },
      },
    })
  }
  return out.length > 0 ? out : undefined
}

async function callUpstreamChat(targetBaseUrl, apiKey, payload) {
  const url = `${targetBaseUrl.replace(/\/+$/, '')}/v1/chat/completions`
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  })
  const text = await resp.text()
  if (!resp.ok) {
    console.error(`[api-bridge] upstream HTTP ${String(resp.status)}: ${text.slice(0, 400)}`)
    throw new Error(`Upstream ${String(resp.status)}: ${text.slice(0, 400)}`)
  }
  return JSON.parse(text)
}

export async function startApiBridge({ targetBaseUrl, apiKey, defaultModel = 'DeepSeek-V4.1-Flash' }) {
  let seq = 0
  const server = createServer(async (req, res) => {
    try {
      const rawUrl = req.url ?? '/'
      const path = rawUrl.split('?')[0] ?? '/'
      if (req.method === 'GET' && path === '/v1/models') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ object: 'list', data: [{ id: defaultModel, object: 'model' }] }))
        return
      }
      const rawBody = await readBody(req)
      const body = rawBody ? JSON.parse(rawBody) : {}

      if (req.method === 'POST' && path === '/v1/responses') {
        const messages = responsesInputToMessages(body)
        const tools = responsesToolsToChat(body.tools)
        const chat = await callUpstreamChat(targetBaseUrl, apiKey, {
          model: defaultModel,
          messages,
          ...(tools ? { tools } : {}),
        })
        const choice = chat.choices?.[0]?.message ?? {}
        const respId = `resp_${String(++seq)}`
        const output = []
        if (typeof choice.content === 'string' && choice.content !== '') {
          output.push({
            type: 'message',
            id: `msg_${respId}`,
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: choice.content, annotations: [] }],
          })
        }
        for (const tc of Array.isArray(choice.tool_calls) ? choice.tool_calls : []) {
          output.push({
            type: 'function_call',
            id: `fc_${String(tc.id ?? output.length)}`,
            call_id: String(tc.id ?? `call_${output.length}`),
            name: String(tc.function?.name ?? ''),
            arguments: String(tc.function?.arguments ?? '{}'),
            status: 'completed',
          })
        }
        const usage = {
          input_tokens: chat.usage?.prompt_tokens ?? 0,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: chat.usage?.completion_tokens ?? 0,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: chat.usage?.total_tokens ?? 0,
        }
        if (body.stream === false) {
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify({ id: respId, object: 'response', status: 'completed', model: defaultModel, output, usage }))
          return
        }
        res.setHeader('content-type', 'text/event-stream')
        writeSse(res, 'response.created', { type: 'response.created', response: { id: respId, status: 'in_progress', model: defaultModel, output: [] } })
        for (let i = 0; i < output.length; i += 1) {
          const item = output[i]
          writeSse(res, 'response.output_item.added', { type: 'response.output_item.added', output_index: i, item })
          if (item.type === 'message') {
            writeSse(res, 'response.content_part.added', {
              type: 'response.content_part.added',
              item_id: item.id,
              output_index: i,
              content_index: 0,
              part: { type: 'output_text', text: '', annotations: [] },
            })
            writeSse(res, 'response.output_text.delta', {
              type: 'response.output_text.delta',
              item_id: item.id,
              output_index: i,
              content_index: 0,
              delta: item.content[0].text,
            })
            writeSse(res, 'response.output_text.done', {
              type: 'response.output_text.done',
              item_id: item.id,
              output_index: i,
              content_index: 0,
              text: item.content[0].text,
            })
            writeSse(res, 'response.content_part.done', {
              type: 'response.content_part.done',
              item_id: item.id,
              output_index: i,
              content_index: 0,
              part: item.content[0],
            })
          } else if (item.type === 'function_call') {
            writeSse(res, 'response.function_call_arguments.delta', {
              type: 'response.function_call_arguments.delta',
              item_id: item.id,
              output_index: i,
              delta: item.arguments,
            })
            writeSse(res, 'response.function_call_arguments.done', {
              type: 'response.function_call_arguments.done',
              item_id: item.id,
              output_index: i,
              arguments: item.arguments,
            })
          }
          writeSse(res, 'response.output_item.done', { type: 'response.output_item.done', output_index: i, item })
        }
        writeSse(res, 'response.completed', { type: 'response.completed', response: { id: respId, status: 'completed', model: defaultModel, output, usage } })
        res.end()
        return
      }

      if (req.method === 'POST' && path === '/v1/messages') {
        const messages = anthropicToChatMessages(body)
        const tools = anthropicToolsToChat(body.tools)
        const chat = await callUpstreamChat(targetBaseUrl, apiKey, {
          model: defaultModel,
          messages,
          ...(tools ? { tools } : {}),
        })
        const choice = chat.choices?.[0]?.message ?? {}
        const msgId = `msg_${String(++seq)}`
        const content = []
        if (typeof choice.content === 'string' && choice.content !== '') {
          content.push({ type: 'text', text: choice.content })
        }
        for (const tc of Array.isArray(choice.tool_calls) ? choice.tool_calls : []) {
          let input = {}
          try {
            input = JSON.parse(tc.function?.arguments ?? '{}')
          } catch {}
          content.push({
            type: 'tool_use',
            id: String(tc.id ?? `toolu_${content.length}`),
            name: String(tc.function?.name ?? ''),
            input,
          })
        }
        if (content.length === 0) content.push({ type: 'text', text: '' })
        const stopReason = Array.isArray(choice.tool_calls) && choice.tool_calls.length > 0 ? 'tool_use' : 'end_turn'
        const usage = { input_tokens: chat.usage?.prompt_tokens ?? 1, output_tokens: chat.usage?.completion_tokens ?? 1 }
        if (body.stream !== true) {
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify({ id: msgId, type: 'message', role: 'assistant', model: defaultModel, content, stop_reason: stopReason, usage }))
          return
        }
        res.setHeader('content-type', 'text/event-stream')
        writeSse(res, 'message_start', {
          type: 'message_start',
          message: { id: msgId, type: 'message', role: 'assistant', model: defaultModel, content: [], stop_reason: null, usage },
        })
        for (let i = 0; i < content.length; i += 1) {
          const block = content[i]
          if (block.type === 'text') {
            writeSse(res, 'content_block_start', { type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } })
            writeSse(res, 'content_block_delta', { type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: block.text } })
            writeSse(res, 'content_block_stop', { type: 'content_block_stop', index: i })
          } else {
            writeSse(res, 'content_block_start', {
              type: 'content_block_start',
              index: i,
              content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
            })
            writeSse(res, 'content_block_delta', {
              type: 'content_block_delta',
              index: i,
              delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
            })
            writeSse(res, 'content_block_stop', { type: 'content_block_stop', index: i })
          }
        }
        writeSse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage })
        writeSse(res, 'message_stop', { type: 'message_stop' })
        res.end()
        return
      }

      res.statusCode = 404
      res.end(JSON.stringify({ error: `Unsupported route ${req.method} ${path}` }))
    } catch (err) {
      res.statusCode = 500
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) } }))
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const addr = server.address()
  const baseUrl = `http://127.0.0.1:${String(addr.port)}`
  return {
    baseUrl,
    close: () => new Promise(resolve => server.close(() => resolve())),
  }
}
