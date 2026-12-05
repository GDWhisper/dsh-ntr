/**
 * dsh-acp-subagents stdio-to-HTTP bridge (fallback when an ACP agent does not
 * advertise `mcpCapabilities.http === true`).
 *
 * Zero third-party dependencies: reads newline-delimited JSON-RPC 2.0 from
 * stdin, forwards each frame over loopback HTTP to `DSH_NTR_INTEROP_URL` with
 * `Authorization: Bearer $DSH_NTR_INTEROP_TOKEN`, and writes JSON-RPC
 * responses back to stdout. `202 Accepted` / empty responses produce no stdout
 * line and never attempt `JSON.parse`. Diagnostics go exclusively to stderr.
 */

import { realpathSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const PARSE_ERROR = -32700
const INTERNAL_ERROR = -32603

function logStderr(text) {
  process.stderr.write(`[dsh-acp-subagents] ${text}\n`)
}

function errorFrame(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function isRequestMessage(message) {
  return message !== null && typeof message === 'object' && !Array.isArray(message) && Object.hasOwn(message, 'id')
}

function defaultPostJson(url, token, payload) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, {
      method: 'POST',
      agent: false,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload, 'utf8'),
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
        Connection: 'close',
      },
    }, res => {
      const chunks = []
      let settled = false
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        if (settled) return
        settled = true
        const status = res.statusCode ?? 500
        resolve({
          status,
          ok: status >= 200 && status < 300,
          text: () => Promise.resolve(Buffer.concat(chunks).toString('utf8')),
        })
      })
      res.on('error', err => {
        if (settled) return
        settled = true
        reject(err)
      })
      res.on('close', () => {
        if (!settled && !res.complete) {
          settled = true
          reject(new Error('HTTP response closed prematurely'))
        }
      })
    })
    req.on('error', reject)
    req.end(payload)
  })
}

/**
 * Forward one parsed JSON-RPC frame to the loopback HTTP endpoint.
 * Returns the parsed JSON-RPC response frame, or `undefined` for notifications /
 * `202 Accepted` empty responses.
 */
export async function forwardJsonRpc(message, config, fetchImpl, warn = logStderr) {
  const url = config?.url ?? process.env.DSH_NTR_INTEROP_URL
  const token = config?.token ?? process.env.DSH_NTR_INTEROP_TOKEN
  const hasId = isRequestMessage(message)
  if (typeof url !== 'string' || url === '' || typeof token !== 'string' || token === '') {
    const errText = 'missing DSH_NTR_INTEROP_URL or DSH_NTR_INTEROP_TOKEN'
    warn(errText)
    return hasId ? errorFrame(message.id, INTERNAL_ERROR, errText) : undefined
  }
  const payload = JSON.stringify(message)
  let res
  try {
    res = fetchImpl !== undefined
      ? await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${token}`,
        },
        body: payload,
      })
      : await defaultPostJson(url, token, payload)
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    warn(`HTTP request failed: ${msg}`)
    return hasId ? errorFrame(message.id, INTERNAL_ERROR, msg) : undefined
  }

  // Streamable HTTP returns 202 Accepted (empty body) for notifications.
  if (res.status === 202) return undefined
  const body = await res.text()
  if (body.trim() === '') {
    if (!res.ok) {
      const msg = `HTTP ${String(res.status)}`
      warn(msg)
      return hasId ? errorFrame(message.id, INTERNAL_ERROR, msg) : undefined
    }
    return undefined
  }
  if (!res.ok) {
    warn(`HTTP ${String(res.status)}: ${body}`)
    return hasId ? errorFrame(message.id, INTERNAL_ERROR, `HTTP ${String(res.status)}`) : undefined
  }
  try {
    return JSON.parse(body)
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    warn(`Invalid JSON from server: ${msg}`)
    return hasId ? errorFrame(message.id, INTERNAL_ERROR, msg) : undefined
  }
}

/** Process one raw line of stdin and return the response frame (or `undefined`). */
export async function handleLine(line, config, fetchImpl, warn = logStderr) {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return errorFrame(null, PARSE_ERROR, 'Parse error')
  }
  return await forwardJsonRpc(message, config, fetchImpl, warn)
}

/** Run the stdio forwarding loop until stdin closes. */
export function startBridge(
  input = process.stdin,
  output = process.stdout,
  config = { url: process.env.DSH_NTR_INTEROP_URL, token: process.env.DSH_NTR_INTEROP_TOKEN },
  fetchImpl,
  warn = logStderr,
) {
  const reader = createInterface({ input, crlfDelay: Infinity })
  const pending = new Set()
  reader.on('line', line => {
    if (line.trim() === '') return
    const task = handleLine(line, config, fetchImpl, warn)
      .then(frame => {
        if (frame !== undefined) output.write(`${JSON.stringify(frame)}\n`)
      })
      .catch(error => {
        warn(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        pending.delete(task)
      })
    pending.add(task)
  })
  reader.on('close', () => {
    void Promise.allSettled([...pending]).then(() => {
      process.exitCode = 0
    })
  })
}

function invokedDirectly() {
  const entry = process.argv[1]
  if (typeof entry !== 'string' || entry === '') return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (invokedDirectly()) startBridge()
