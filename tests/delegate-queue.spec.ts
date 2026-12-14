/**
 * Shared per-agent serial queue: tasks submitted in the same tick must chain,
 * not overlap (the ACP advisor and delegations share this queue).
 */
import { describe, expect, it } from 'vitest'
import { AcpDelegateService } from '../src/bridge.ts'

describe('AcpDelegateService.runSerialized', () => {
  it('serializes same-tick tasks on one non-A1 agent queue', async () => {
    const service = new AcpDelegateService({} as never)
    const order: string[] = []
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const signal = new AbortController().signal
    const first = service.runSerialized('agent-a', 'fake-acp', signal, async () => {
      order.push('first-start')
      await gate
      order.push('first-end')
      return 'first'
    })
    const second = service.runSerialized('agent-a', 'fake-acp', signal, async () => {
      order.push('second-start')
      return 'second'
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(order).toEqual(['first-start'])
    release()
    await expect(Promise.all([first, second])).resolves.toEqual(['first', 'second'])
    expect(order).toEqual(['first-start', 'first-end', 'second-start'])
  })

  it('lets different agents run in parallel and rejects a queued waiter on abort', async () => {
    const service = new AcpDelegateService({} as never)
    const order: string[] = []
    let releaseA!: () => void
    const gateA = new Promise<void>(resolve => { releaseA = resolve })
    const signal = new AbortController().signal
    const a = service.runSerialized('agent-a', 'fake-acp', signal, async () => {
      order.push('a-start')
      await gateA
      return 'a'
    })
    const b = await service.runSerialized('agent-b', 'fake-acp', signal, async () => {
      order.push('b-start')
      return 'b'
    })
    expect(b).toBe('b')
    expect(order).toEqual(['a-start', 'b-start'])

    const waiter = new AbortController()
    const queued = service.runSerialized('agent-a', 'fake-acp', waiter.signal, async () => 'never')
    const aborting = queued.then(() => 'resolved', () => 'rejected')
    waiter.abort()
    expect(await aborting).toBe('rejected')
    releaseA()
    expect(await a).toBe('a')
  })
})
