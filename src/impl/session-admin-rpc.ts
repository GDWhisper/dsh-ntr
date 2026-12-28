/**
 * Pure RPC validation and routing for native session management
 * (`agent/session-caps`, `agent/session-list`, `agent/session-delete`,
 * `agent/session-delete-batch`, `agent/session-archive-dsh`).
 *
 * Extracted from `src/impl/dispatch.ts` so the dispatcher stays well below the
 * file-size ceiling as the session-admin surface grows.
 */

import type {
  AgentSessionArchiveDshResult,
  AgentSessionCapsResult,
  AgentSessionDeleteBatchResult,
  AgentSessionDeleteResult,
  AgentSessionListResult,
  RpcResult,
} from '../protocol.ts'
import {
  SESSION_ADMIN_BATCH_DELETE_MAX,
  SESSION_ADMIN_CURSOR_MAX,
  SESSION_ADMIN_CWD_MAX,
  SESSION_ADMIN_ID_MAX,
} from '../protocol.ts'
import { AcpError } from './errors.ts'

export interface SessionAdminRpcSurface {
  agentSessionCaps?(agentId: string): AgentSessionCapsResult
  listAgentSessions?(agentId: string, input: { cwd?: string; allDirectories?: boolean; cursor?: string }): Promise<AgentSessionListResult>
  deleteAgentSession?(agentId: string, sessionId: string, options?: { allowArchived?: boolean; deleteArchivedDsh?: boolean }): Promise<AgentSessionDeleteResult>
  deleteAgentSessionsBatch?(agentId: string, sessionIds: readonly string[], options?: { allowArchived?: boolean; deleteArchivedDsh?: boolean }): Promise<AgentSessionDeleteBatchResult>
  archiveAgentSessionDsh?(agentId: string, sessionId: string, dshSessionIds?: readonly string[]): Promise<AgentSessionArchiveDshResult>
}

const ok = <T>(value: T): RpcResult<T> => ({ ok: true, value })
const fail = (code: string, message: string): RpcResult<never> => ({ ok: false, error: { code, message, details: {} } })

function requireStr(obj: Record<string, unknown>, key: string, max: number): string {
  const v = obj[key]
  if (typeof v !== 'string' || v === '' || v.length > max) {
    throw new AcpError('bad_payload', `acp: ${key} must be a non-empty string (<= ${max} chars)`)
  }
  return v
}

function optionalStr(obj: Record<string, unknown>, key: string, max: number): string | undefined {
  const v = obj[key]
  if (v === undefined || v === '') return undefined
  if (typeof v !== 'string' || v.length > max) {
    throw new AcpError('bad_payload', `acp: ${key} must be a string (<= ${max} chars)`)
  }
  return v
}

function parseDeleteOptions(body: Record<string, unknown>): { allowArchived: boolean; deleteArchivedDsh: boolean } {
  if (body.allowArchived !== undefined && typeof body.allowArchived !== 'boolean') {
    throw new AcpError('bad_payload', 'acp: allowArchived must be a boolean')
  }
  if (body.deleteArchivedDsh !== undefined && typeof body.deleteArchivedDsh !== 'boolean') {
    throw new AcpError('bad_payload', 'acp: deleteArchivedDsh must be a boolean')
  }
  if (body.deleteArchivedDsh === true && body.allowArchived !== true) {
    throw new AcpError('bad_payload', 'acp: deleteArchivedDsh requires allowArchived: true')
  }
  return { allowArchived: body.allowArchived === true, deleteArchivedDsh: body.deleteArchivedDsh === true }
}

/** Dispatch one `agent/session-*` endpoint, or return `undefined` when unrelated. */
export async function dispatchSessionAdminRpc(
  manager: SessionAdminRpcSurface,
  endpoint: string,
  body: Record<string, unknown>,
): Promise<RpcResult<unknown> | undefined> {
  switch (endpoint) {
    case 'agent/session-caps': {
      const agentId = requireStr(body, 'agentId', 64)
      if (manager.agentSessionCaps === undefined) {
        return fail('unsupported', 'acp: agent/session-caps is not available')
      }
      return ok(manager.agentSessionCaps(agentId))
    }
    case 'agent/session-list': {
      const agentId = requireStr(body, 'agentId', 64)
      const cwd = optionalStr(body, 'cwd', SESSION_ADMIN_CWD_MAX)
      const cursor = optionalStr(body, 'cursor', SESSION_ADMIN_CURSOR_MAX)
      if (body.allDirectories !== undefined && typeof body.allDirectories !== 'boolean') {
        throw new AcpError('bad_payload', 'acp: allDirectories must be a boolean')
      }
      if (manager.listAgentSessions === undefined) {
        return fail('unsupported', 'acp: agent/session-list is not available')
      }
      const allDirectories = body.allDirectories === true
      return ok(await manager.listAgentSessions(agentId, {
        ...(cwd === undefined ? {} : { cwd }),
        ...(allDirectories ? { allDirectories: true } : {}),
        ...(cursor === undefined ? {} : { cursor }),
      }))
    }
    case 'agent/session-delete': {
      const agentId = requireStr(body, 'agentId', 64)
      const sessionId = requireStr(body, 'sessionId', SESSION_ADMIN_ID_MAX)
      const { allowArchived, deleteArchivedDsh } = parseDeleteOptions(body)
      if (manager.deleteAgentSession === undefined) {
        return fail('unsupported', 'acp: agent/session-delete is not available')
      }
      return ok(await (allowArchived
        ? manager.deleteAgentSession(agentId, sessionId, {
            allowArchived: true,
            ...(deleteArchivedDsh ? { deleteArchivedDsh: true } : {}),
          })
        : manager.deleteAgentSession(agentId, sessionId)))
    }
    case 'agent/session-delete-batch': {
      const agentId = requireStr(body, 'agentId', 64)
      const rawIds = body.sessionIds
      if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > SESSION_ADMIN_BATCH_DELETE_MAX) {
        throw new AcpError('bad_payload', `acp: sessionIds must be a non-empty array (<= ${SESSION_ADMIN_BATCH_DELETE_MAX} items)`)
      }
      const sessionIds: string[] = []
      for (const entry of rawIds) {
        if (typeof entry !== 'string' || entry === '' || entry.length > SESSION_ADMIN_ID_MAX) {
          throw new AcpError('bad_payload', `acp: every sessionId must be a non-empty string (<= ${SESSION_ADMIN_ID_MAX} chars)`)
        }
        sessionIds.push(entry)
      }
      const { allowArchived, deleteArchivedDsh } = parseDeleteOptions(body)
      if (manager.deleteAgentSessionsBatch === undefined) {
        return fail('unsupported', 'acp: agent/session-delete-batch is not available')
      }
      return ok(await (allowArchived
        ? manager.deleteAgentSessionsBatch(agentId, sessionIds, {
            allowArchived: true,
            ...(deleteArchivedDsh ? { deleteArchivedDsh: true } : {}),
          })
        : manager.deleteAgentSessionsBatch(agentId, sessionIds)))
    }
    case 'agent/session-archive-dsh': {
      const agentId = requireStr(body, 'agentId', 64)
      const sessionId = requireStr(body, 'sessionId', SESSION_ADMIN_ID_MAX)
      let dshSessionIds: string[] | undefined
      if (body.dshSessionIds !== undefined) {
        if (!Array.isArray(body.dshSessionIds) || body.dshSessionIds.length === 0 || body.dshSessionIds.length > SESSION_ADMIN_BATCH_DELETE_MAX) {
          throw new AcpError('bad_payload', `acp: dshSessionIds must be a non-empty array (<= ${SESSION_ADMIN_BATCH_DELETE_MAX} items)`)
        }
        dshSessionIds = []
        for (const entry of body.dshSessionIds) {
          if (typeof entry !== 'string' || entry === '' || entry.length > SESSION_ADMIN_ID_MAX) {
            throw new AcpError('bad_payload', `acp: every dshSessionId must be a non-empty string (<= ${SESSION_ADMIN_ID_MAX} chars)`)
          }
          dshSessionIds.push(entry)
        }
      }
      if (manager.archiveAgentSessionDsh === undefined) {
        return fail('unsupported', 'acp: agent/session-archive-dsh is not available')
      }
      return ok(await (dshSessionIds === undefined
        ? manager.archiveAgentSessionDsh(agentId, sessionId)
        : manager.archiveAgentSessionDsh(agentId, sessionId, dshSessionIds)))
    }
    default:
      return undefined
  }
}
