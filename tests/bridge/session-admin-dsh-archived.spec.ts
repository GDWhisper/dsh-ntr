/**
 * SessionAdminService through the bridge manager: the explicit
 * `deleteArchivedDsh` path deletes the archived DSH conversations before the
 * native agent session, leaves the native side untouched when that cannot
 * happen, and reports host cleanup leftovers.
 */

import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventHub } from '../../src/impl.ts'
import { BridgeManager } from '../../src/bridge.ts'
import { def as mockDef } from './harness.ts'

describe('SessionAdminService archived DSH delete', () => {
  const setup = (env: Record<string, string> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-session-admin-dsh-'))
    const log = join(dir, 'requests.log')
    const manager = new BridgeManager([
      { ...mockDef, env: { MOCK_SESSION_ADMIN_LOG: log, ...env } },
    ], new EventHub(), 500, join(dir, 'agents.json'), join(dir, 'model-catalog.json'), false)
    const close = async (): Promise<void> => {
      await manager.shutdownAll()
      rmSync(dir, { recursive: true, force: true })
    }
    const requests = (): Array<{ method: string; params: Record<string, unknown> }> => {
      try {
        return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
          .map(line => JSON.parse(line) as { method: string; params: Record<string, unknown> })
      } catch { return [] }
    }
    return { dir, log, manager, close, requests }
  }
  it('also deletes the archived DSH conversations when deleteArchivedDsh is requested', async () => {
    const { dir, manager, close, requests } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      manager.setDshSessionExistsResolver(() => async id => (id === 'dsh-archived' ? 'archived' : 'absent'))
      const seenAtHostDelete: string[] = []
      const asked: string[] = []
      manager.setDshArchivedDeleteResolver(() => ({
        supported: true,
        async delete(ids) {
          seenAtHostDelete.push(...requests().map(entry => entry.method))
          asked.push(...ids)
          return { deleted: [...ids], failed: [], cleanupFailures: [] }
        },
      }))
      const session = await manager.getOrCreateDshSession('dsh-archived', 'mock')
      session.acpSessionId = 'native-a'
      manager.releaseChatSession('dsh-archived')
      expect(manager.agentSessionCaps('mock').canDeleteArchivedDsh).toBe(true)

      const result = await manager.deleteAgentSession('mock', 'native-a', { allowArchived: true, deleteArchivedDsh: true })
      expect(result).toEqual({
        deleted: true,
        cleanedOrphan: false,
        unlinkedArchived: true,
        deletedArchivedDsh: ['dsh-archived'],
      })
      expect(asked).toEqual(['dsh-archived'])
      // The DSH conversations are removed before the agent-side delete request is sent.
      expect(seenAtHostDelete).not.toContain('session/delete')
      expect(requests().map(entry => entry.method)).toContain('session/delete')
      expect(manager.chatSessions('dsh-archived')).toEqual([])
    } finally {
      await close()
    }
  }, 30_000)

  it('refuses before the native delete when no host can delete archived DSH conversations', async () => {
    const { dir, manager, close, requests } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      manager.setDshSessionExistsResolver(() => async id => (id === 'dsh-archived' ? 'archived' : 'absent'))
      const session = await manager.getOrCreateDshSession('dsh-archived', 'mock')
      session.acpSessionId = 'native-a'
      manager.releaseChatSession('dsh-archived')
      expect(manager.agentSessionCaps('mock').canDeleteArchivedDsh).toBe(false)

      await expect(manager.deleteAgentSession('mock', 'native-a', { allowArchived: true, deleteArchivedDsh: true }))
        .rejects.toMatchObject({ code: 'session_delete_unsupported' })
      expect(manager.chatSessions('dsh-archived')).toHaveLength(1)
      expect(requests().map(entry => entry.method)).not.toContain('session/delete')
    } finally {
      await close()
    }
  }, 30_000)

  it('leaves the native session untouched when the archived-DSH delete only partly succeeds', async () => {
    const { dir, manager, close, requests } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      manager.setDshSessionExistsResolver(() => async id => (id === 'dsh-archived' ? 'archived' : 'absent'))
      manager.setDshArchivedDeleteResolver(() => ({
        supported: true,
        async delete(ids) {
          return {
            deleted: [],
            failed: ids.map(sessionId => ({ sessionId, message: 'delete failed' })),
            cleanupFailures: ids.map(sessionId => ({ sessionId, message: 'archive set: gone' })),
          }
        },
      }))
      const session = await manager.getOrCreateDshSession('dsh-archived', 'mock')
      session.acpSessionId = 'native-a'
      manager.releaseChatSession('dsh-archived')

      let failure: unknown
      try {
        await manager.deleteAgentSession('mock', 'native-a', { allowArchived: true, deleteArchivedDsh: true })
      } catch (error) { failure = error }
      expect(failure).toMatchObject({ code: 'session_delete_failed' })
      expect(String(failure)).toContain('delete failed')
      expect(String(failure)).toContain('archive set: gone')
      expect(manager.chatSessions('dsh-archived')).toHaveLength(1)
      expect(requests().map(entry => entry.method)).not.toContain('session/delete')
    } finally {
      await close()
    }
  }, 30_000)

  it('notes the already-deleted DSH conversations and leftovers when the native delete then fails', async () => {
    const { dir, manager, close } = setup({
      MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1', MOCK_SESSION_ADMIN_MODE: 'error',
    })
    try {
      manager.setDshSessionExistsResolver(() => async id => (id === 'dsh-archived' ? 'archived' : 'absent'))
      manager.setDshArchivedDeleteResolver(() => ({
        supported: true,
        async delete(ids) {
          return {
            deleted: [...ids],
            failed: [],
            cleanupFailures: [{ sessionId: 'dsh-archived', message: 'archive set: gone' }],
          }
        },
      }))
      const session = await manager.getOrCreateDshSession('dsh-archived', 'mock')
      session.acpSessionId = 'native-a'
      manager.releaseChatSession('dsh-archived')

      let failure: unknown
      try {
        await manager.deleteAgentSession('mock', 'native-a', { allowArchived: true, deleteArchivedDsh: true })
      } catch (error) { failure = error }
      expect(failure).toMatchObject({ code: 'session_delete_failed' })
      expect(String(failure)).toContain('1 archived DSH conversation(s) were already deleted')
      expect(String(failure)).toContain('archive set: gone')
      // The native side is still there: its rows are not unlinked before the agent delete succeeds.
      expect(manager.chatSessions('dsh-archived')).toHaveLength(1)
    } finally {
      await close()
    }
  }, 30_000)
  it('reports leftover host cleanup after the archived-DSH delete and still removes the native session', async () => {
    const { dir, manager, close } = setup({ MOCK_SESSION_LIST: '1', MOCK_SESSION_DELETE: '1' })
    try {
      manager.setDshSessionExistsResolver(() => async id => (id === 'dsh-archived' ? 'archived' : 'absent'))
      manager.setDshArchivedDeleteResolver(() => ({
        supported: true,
        async delete(ids) {
          return { deleted: [...ids], failed: [], cleanupFailures: [{ sessionId: 'dsh-archived', message: 'archive set: gone' }] }
        },
      }))
      const session = await manager.getOrCreateDshSession('dsh-archived', 'mock')
      session.acpSessionId = 'native-a'
      manager.releaseChatSession('dsh-archived')

      const result = await manager.deleteAgentSession('mock', 'native-a', { allowArchived: true, deleteArchivedDsh: true })
      expect(result).toMatchObject({
        deleted: true,
        unlinkedArchived: true,
        deletedArchivedDsh: ['dsh-archived'],
      })
      expect(result.archivedDshCleanupError).toContain('archive set: gone')
      expect(manager.chatSessions('dsh-archived')).toEqual([])
    } finally {
      await close()
    }
  }, 30_000)
})
