/**
 * Small session/error fact helpers shared by the advisor service modules.
 */

import type { AdvisorSessionLike } from './advisor-types.ts'

const SOURCE_KIND = 'dsh-ntr'
const SOURCE_FORM = 'relay'

/** R1: did any step after the last relay message contain a tool call? */
export function toolCallAfterLastRelay(session: AdvisorSessionLike): boolean {
  try {
    if (typeof session.deriveMessages !== 'function') return false
    const messages = session.deriveMessages()
    let lastRelay = -1
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      const source = message?.source as { kind?: unknown; form?: unknown } | undefined
      if (message?.role === 'user' && source?.kind === SOURCE_KIND && source?.form === SOURCE_FORM) {
        lastRelay = index
        break
      }
    }
    if (lastRelay < 0) return false
    for (let index = lastRelay + 1; index < messages.length; index += 1) {
      const message = messages[index]
      if (message?.role !== 'assistant') continue
      const content = Array.isArray(message.content) ? message.content : []
      if (content.some(block => block?.type === 'tool-call')) return true
    }
    return false
  } catch {
    return false
  }
}

export function describeAdvisorError(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : 'unknown error'
}
