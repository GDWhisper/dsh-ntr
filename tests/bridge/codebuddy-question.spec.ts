/**
 * CodeBuddy's question round-trip, end to end over a REAL stdio ACP child.
 *
 * Static analysis said the choices live in `rawInput.questions` and the answer
 * leaves on `_codebuddy.ai/resolveInterruption`; only a real process can prove
 * the plugin actually sends it. The mock parks its turn until that extension
 * arrives and echoes the answer that DID arrive, so `cbanswer=timeout` is the
 * failure this suite exists to catch.
 *
 * The agent is launched through a shim whose basename is `codebuddy`, because
 * `isCodeBuddyCommand` gates on the real command line — a test that bypassed the
 * gate would prove nothing about the deployed path (`codebuddy --acp`).
 */
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { BridgeManager } from '../../src/bridge.ts'
import { EventHub } from '../../src/impl.ts'
import type { AcpAgentDef, AcpEvent } from '../../src/protocol.ts'
import { MOCK, until } from './harness.ts'

/** A `codebuddy` executable that runs the mock agent, on either platform. */
function codebuddyShim(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ntr-cb-'))
  if (process.platform === 'win32') {
    const file = join(dir, 'codebuddy.cmd')
    writeFileSync(file, `@echo off\r\n"${process.execPath}" "${MOCK}" %*\r\n`)
    return file
  }
  const file = join(dir, 'codebuddy')
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${MOCK}" "$@"\n`)
  chmodSync(file, 0o755)
  return file
}

const shim = codebuddyShim()

function cbDef(env: Record<string, string>): AcpAgentDef {
  return {
    id: 'cb',
    title: 'CodeBuddy',
    command: shim,
    args: ['--acp'],
    env,
    cwd: tmpdir(),
    allowedCwdRoots: [tmpdir()],
  }
}

function makeManager(env: Record<string, string>) {
  const hub = new EventHub()
  const events: AcpEvent[] = []
  hub.subscribe(event => { events.push(event) })
  const manager = new BridgeManager([cbDef(env)], hub, 500)
  const waitFor = <T extends AcpEvent['type']>(
    type: T,
    predicate: (event: Extract<AcpEvent, { type: T }>) => boolean,
    timeoutMs = 15_000,
  ): Promise<Extract<AcpEvent, { type: T }>> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeoutMs)
      const matches = (event: AcpEvent): event is Extract<AcpEvent, { type: T }> =>
        event.type === type && predicate(event as Extract<AcpEvent, { type: T }>)
      const unsub = hub.subscribe(event => {
        if (!matches(event)) return
        clearTimeout(timer)
        unsub()
        resolve(event)
      })
      const existing = events.find(matches)
      if (existing !== undefined) {
        clearTimeout(timer)
        unsub()
        resolve(existing)
      }
    })
  return { hub, events, manager, waitFor }
}

function transcriptText(events: AcpEvent[], sessionId: string): string {
  return events
    .filter((event): event is Extract<AcpEvent, { type: 'session/update' }> => event.type === 'session/update')
    .filter(event => event.sessionId === sessionId)
    .map(event => JSON.stringify(event.update))
    .join('\n')
}

describe('a CodeBuddy question is asked as a form and answered over the extension', () => {
  afterAll(async () => { await manager.shutdownAll() })
  const { events, manager, waitFor } = makeManager({})

  it('delivers the chosen label and settles the ask as `answered`', async () => {
    const { sessionId } = await manager.startSession('cb', tmpdir())
    // NOT awaited: the turn cannot finish until the question is answered, so
    // awaiting the prompt here would deadlock the very round-trip under test.
    const turn = manager.prompt(sessionId, 'CBASK')
    // The card: the real choices, not the approval vocabulary.
    const ask = await waitFor('permission/request', event => event.sessionId === sessionId)
    expect(ask).toMatchObject({
      askKind: 'question',
      reason: 'Which bug should I fix first?',
      questions: [{
        question: 'Which bug should I fix first?',
        header: 'Priority',
        options: [{ label: 'Crash on save' }, { label: 'Slow list', description: 'List loads in 4s' }],
      }],
    })
    // The approval options are still there — they are what releases the agent.
    expect(ask.options.map(option => option.name)).toEqual(['Always Allow', 'Allow', 'Reject'])

    const resolved = waitFor('permission/resolved', event => event.requestId === ask.requestId)
    await manager.respondPermission(ask.requestId, undefined, { q_0: 'Slow list' })
    await expect(resolved).resolves.toMatchObject({ outcome: { outcome: 'answered' } })

    await expect(turn).resolves.toMatchObject({ turnId: expect.any(String) })
    // The mock waited for the EXTENSION; its echo names the label that arrived.
    await until(() => transcriptText(events, sessionId).includes('cbanswer=Slow list'))
    // …and the permission response never looked like a grant.
    expect(transcriptText(events, sessionId)).toContain('perm=cancelled')
    await manager.closeSession(sessionId)
  }, 30_000)

  it('keeps the ask pending and reports the failure when the extension is missing', async () => {
    const broken = makeManager({ MOCK_CB_NO_EXTENSION: '1' })
    try {
      const { sessionId } = await broken.manager.startSession('cb', tmpdir())
      void broken.manager.prompt(sessionId, 'CBASK')
      const ask = await broken.waitFor('permission/request', event => event.sessionId === sessionId)
      // An older build without the method must NOT look like a delivered answer:
      // the entry stays answerable and the error reaches the card.
      await expect(broken.manager.respondPermission(ask.requestId, undefined, { q_0: 'Slow list' }))
        .rejects.toMatchObject({ code: 'send_failed' })
      const bridge = [...broken.manager.bridges.values()][0]
      expect(bridge?.permissions.has(ask.requestId)).toBe(true)
      bridge?.permissions.respond(ask.requestId, { outcome: 'cancelled' })
      await broken.manager.closeSession(sessionId)
    } finally {
      await broken.manager.shutdownAll()
    }
  })

  it('answers the deadline with the question`s OWN first label', async () => {
    // The `first` rung on a real timer: the label must come from
    // `questions[0].options[0]`, never from the approval options — `allow_always`
    // would be a permanent grant for a question nobody asked to grant.
    const expiring = makeManager({})
    try {
      const { sessionId } = await expiring.manager.startSession('cb', tmpdir())
      // The window is a bridge knob, so the test does not wait for a real
      // timeout; the ask itself is the mock's, so the whole path is real.
      const bridge = [...expiring.manager.bridges.values()][0]
      if (bridge === undefined) throw new Error('no bridge')
      bridge.applyApprovalDeadlines({ elicitationTimeoutMs: 40, questionTimeoutMode: 'first' } as never)
      void expiring.manager.prompt(sessionId, 'CBASK')
      const ask = await expiring.waitFor('permission/request', event => event.sessionId === sessionId)
      expect(ask.autoOptionName).toBe('Crash on save')
      const expired = await expiring.waitFor('permission/expired', event => event.sessionId === sessionId, 30_000)
      expect(expired).toMatchObject({
        askKind: 'question',
        optionName: 'Crash on save',
        outcome: { outcome: 'answered' },
      })
      await until(() => transcriptText(expiring.events, sessionId).includes('cbanswer=Crash on save'))
      await expiring.manager.closeSession(sessionId)
    } finally {
      await expiring.manager.shutdownAll()
    }
  }, 30_000)
})

describe('concurrent answers for one question', () => {
  it('sends ONCE when the user double-clicks', async () => {
    const log = join(tmpdir(), `ntr-cb-answers-${String(process.pid)}-${String(Date.now())}.log`)
    const single = makeManager({ MOCK_CB_ANSWER_LOG: log })
    try {
      const { sessionId } = await single.manager.startSession('cb', tmpdir())
      void single.manager.prompt(sessionId, 'CBASK')
      const ask = await single.waitFor('permission/request', event => event.sessionId === sessionId)
      // Two clicks in the same tick: the second must lose the mutex, not send a
      // conflicting answer the agent would have to choose between. Both
      // promises get a handler immediately — an unhandled rejection here would
      // abort the run before the assertions below.
      const firstClick = single.manager.respondPermission(ask.requestId, undefined, { q_0: 'Slow list' })
      const secondClick = single.manager.respondPermission(ask.requestId, undefined, { q_0: 'Crash on save' })
        .then(() => 'accepted' as const, () => 'rejected' as const)
      await firstClick
      expect(await secondClick).toBe('rejected')
      await until(() => transcriptText(single.events, sessionId).includes('cbanswer=Slow list'))
      const lines = readFileSync(log, 'utf8').trim().split('\n')
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain('Slow list')
      await single.manager.closeSession(sessionId)
    } finally {
      await single.manager.shutdownAll()
    }
  }, 30_000)

  it('refuses an approval option for a question, and refuses to cancel one mid-delivery', async () => {
    // The `/acp` RPC plane is public. Two ways it could break a structured ask:
    // (a) an `optionId` would grant `allow`, which makes the agent believe the
    // user declined to answer; (b) cancelling while the answer is on the wire
    // would hide the card and report "cancelled" while the agent acts on it.
    const single = makeManager({ MOCK_CB_DELAY_MS: '400' })
    try {
      const { sessionId } = await single.manager.startSession('cb', tmpdir())
      void single.manager.prompt(sessionId, 'CBASK')
      const ask = await single.waitFor('permission/request', event => event.sessionId === sessionId)
      await expect(single.manager.respondPermission(ask.requestId, 'always'))
        .rejects.toMatchObject({ code: 'bad_payload' })
      // Send, and cancel WHILE it is in flight: the agent is about to receive
      // the answer, so cancelling would misreport the outcome.
      const delivering = single.manager.respondPermission(ask.requestId, undefined, { q_0: 'Slow list' })
      // Give the send a beat to claim the mutex before cancelling.
      await new Promise(resolve => setTimeout(resolve, 80))
      await expect(single.manager.respondPermission(ask.requestId, undefined))
        .rejects.toMatchObject({ code: 'unknown_request' })
      await delivering
      await until(() => transcriptText(single.events, sessionId).includes('cbanswer=Slow list'))
      await single.manager.closeSession(sessionId)
    } finally {
      await single.manager.shutdownAll()
    }
  }, 30_000)
})