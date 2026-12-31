import type { ChildProcess, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgyUsageService } from '../src/bridge/agy-usage-service.ts'
import { ModelCatalogService, type CatalogHost } from '../src/bridge/catalog-service.ts'
import {
  DOUBAO_MODEL_RATES_FILE,
  DoubaoModelRatesService,
  probeDoubaoDeviceId,
  readDoubaoModelRates,
} from '../src/bridge/doubao-model-rates.ts'
import { DOUBAO_WEBCOOKIE_FILE, DoubaoQuotaService } from '../src/bridge/doubao-quota-service.ts'
import { EventHub } from '../src/impl.ts'
import type { AcpAgentDef, AgentUsageResult } from '../src/protocol.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch { /* best effort */ }
  }
  dirs.length = 0
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'doubao-rates-test-'))
  dirs.push(dir)
  return dir
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

/** A minimal brief_list answer: chat mode + office mode rows, like the live one. */
const briefPayload = {
  code: 0,
  data: {
    entry_list: [
      { action_bar_key: 'coco_instruction', action_type: 7, name: '图片生成' },
      {
        action_bar_key: 'coco_deep_thinking',
        action_type: 11,
        active_switch_conf: {
          menu_conf_v2: {
            mode_list: {
              item_list: [
                {
                  mode_id: '1',
                  default_conversation_mode: 'chat',
                  model_list: { item_list: [{ model_item_key: '3', name: '专家', tag_list: [{ text: '即将升级到工作模式' }] }] },
                },
                {
                  mode_id: '3',
                  default_conversation_mode: 'office',
                  model_list: {
                    item_list: [
                      { model_item_key: '9', name: '自动', tag_list: [{ text: '小额免费' }] },
                      { model_item_key: 'person-qwen4-max', name: 'Qwen 4 Max', tag_list: [{ text: '0.47x' }] },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    ],
  },
}

interface RatesFetchOptions {
  payload?: unknown
  status?: number
}

function ratesFetch(options: RatesFetchOptions = {}): { fetcher: typeof fetch; urls: URL[]; headers: Headers[]; bodies: string[] } {
  const urls: URL[] = []
  const headers: Headers[] = []
  const bodies: string[] = []
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    urls.push(new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url))
    headers.push(new Headers(init?.headers))
    bodies.push(typeof init?.body === 'string' ? init.body : '')
    return jsonResponse(options.payload ?? briefPayload, options.status ?? 200)
  }) as typeof fetch
  return { fetcher, urls, headers, bodies }
}

describe('readDoubaoModelRates', () => {
  it('calls brief_list with the CLI-shaped request and returns the office-mode rate tags', async () => {
    const { fetcher, urls, headers, bodies } = ratesFetch()
    const result = await readDoubaoModelRates('sessionid=s; other=1', { deviceId: 'dev-1', fetcher })
    expect(result.error).toBeUndefined()
    expect(result.rates).toEqual({ '9': '小额免费', 'person-qwen4-max': '0.47x' })
    const url = urls[0]!
    expect(url.pathname).toBe('/alice/slot/action_bar_v3/brief_list')
    expect(url.searchParams.get('aid')).toBe('1072024')
    expect(url.searchParams.get('pkg_type')).toBe('inhouse_version')
    expect(url.searchParams.get('device_id')).toBe('dev-1')
    expect(url.searchParams.get('doubao_device_platform')).toBe('desktop')
    expect(url.searchParams.get('client_platform')).toBe('pc_client')
    const sent = headers[0]!
    expect(sent.get('cookie')).toBe('sessionid=s; other=1')
    expect(sent.get('user-agent')).toContain('DoubaoCli/')
    expect(JSON.parse(bodies[0]!).language_code).toBe('zh')
  })

  it('refuses a cookie without sessionid before any network call', async () => {
    const { fetcher, urls } = ratesFetch()
    const result = await readDoubaoModelRates('other=1', { deviceId: 'dev-1', fetcher })
    expect(result.error).toContain('sessionid')
    expect(urls).toEqual([])
  })

  it('reports HTTP and envelope failures without a partial table', async () => {
    const http = await readDoubaoModelRates('sessionid=s', { deviceId: 'd', fetcher: ratesFetch({ status: 500 }).fetcher })
    expect(http.error).toContain('HTTP 500')
    expect(http.rates).toBeUndefined()

    const envelope = await readDoubaoModelRates('sessionid=s', {
      deviceId: 'd',
      fetcher: ratesFetch({ payload: { code: 13, message: '会话过期' } }).fetcher,
    })
    expect(envelope.error).toContain('会话过期')

    const empty = await readDoubaoModelRates('sessionid=s', {
      deviceId: 'd',
      fetcher: ratesFetch({ payload: { code: 0, data: { entry_list: [] } } }).fetcher,
    })
    expect(empty.error).toContain('没有返回计费倍率')
  })
})

describe('DoubaoModelRatesService', () => {
  it('caches the table on disk and reloads it after a host restart', async () => {
    const dir = tempDir()
    const filePath = join(dir, DOUBAO_MODEL_RATES_FILE)
    const onUpdated = vi.fn()
    let seen: unknown[] = []
    const { fetcher, urls } = ratesFetch()
    const service = new DoubaoModelRatesService({
      filePath,
      fetcher,
      resolveDeviceId: async (command, env) => {
        seen = [command, env]
        return command === 'doubao' ? 'dev-1' : undefined
      },
      onUpdated,
    })
    await service.refresh({ cookie: 'sessionid=s', command: 'doubao', env: { DOUBAO_HOME: '/x' } })
    expect(seen).toEqual(['doubao', { DOUBAO_HOME: '/x' }])
    expect(service.rateOf('person-qwen4-max')).toBe('0.47x')
    expect(service.rateOf('missing')).toBeUndefined()
    expect(service.rateOf('constructor')).toBeUndefined()
    expect(urls).toHaveLength(1)
    expect(onUpdated).toHaveBeenCalledTimes(1)
    expect(readdirSync(dir)).toEqual([DOUBAO_MODEL_RATES_FILE])

    const stored = JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, unknown>
    expect(stored.version).toBe(1)
    expect(stored.rates).toEqual({ '9': '小额免费', 'person-qwen4-max': '0.47x' })
    expect(typeof stored.fetchedAt).toBe('number')

    const reloaded = new DoubaoModelRatesService({ filePath })
    expect(reloaded.rateOf('9')).toBe('小额免费')
    expect(reloaded.snapshot()?.rates).toEqual({ '9': '小额免费', 'person-qwen4-max': '0.47x' })
  })

  it('does not announce an unchanged table and keeps the old one when a refresh fails', async () => {
    const dir = tempDir()
    const filePath = join(dir, DOUBAO_MODEL_RATES_FILE)
    const onUpdated = vi.fn()
    let payload: unknown = briefPayload
    let fetches = 0
    const fetcher = (async () => { fetches += 1; return jsonResponse(payload) }) as typeof fetch
    const service = new DoubaoModelRatesService({
      filePath,
      fetcher,
      resolveDeviceId: async command => (command === 'doubao' ? 'dev-1' : undefined),
      onUpdated,
    })
    await service.refresh({ cookie: 'sessionid=s', command: 'doubao' })
    expect(onUpdated).toHaveBeenCalledTimes(1)
    expect(fetches).toBe(1)
    await service.refresh({ cookie: 'sessionid=s', command: 'doubao' })
    expect(onUpdated).toHaveBeenCalledTimes(1)
    expect(fetches).toBe(2)

    payload = { code: 0, data: { entry_list: [] } }
    await service.refresh({ cookie: 'sessionid=s', command: 'doubao' })
    expect(service.rateOf('person-qwen4-max')).toBe('0.47x')
    expect(onUpdated).toHaveBeenCalledTimes(1)
    expect(fetches).toBe(3)

    // No CLI program → no device id → no network read at all.
    payload = briefPayload
    await service.refresh({ cookie: 'sessionid=s', command: undefined })
    expect(fetches).toBe(3)
    expect(onUpdated).toHaveBeenCalledTimes(1)
  })

  it('runs one read for overlapping refreshes and stops writing after dispose', async () => {
    const dir = tempDir()
    const filePath = join(dir, DOUBAO_MODEL_RATES_FILE)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let fetches = 0
    const fetcher = (async () => { fetches += 1; await gate; return jsonResponse(briefPayload) }) as typeof fetch
    const onUpdated = vi.fn()
    const service = new DoubaoModelRatesService({ filePath, fetcher, resolveDeviceId: async () => 'dev-1', onUpdated })
    const first = service.refresh({ cookie: 'sessionid=s', command: 'doubao' })
    const second = service.refresh({ cookie: 'sessionid=s', command: 'doubao' })
    release()
    await Promise.all([first, second])
    expect(fetches).toBe(1)
    expect(service.rateOf('9')).toBe('小额免费')
    expect(onUpdated).toHaveBeenCalledTimes(1)

    const lateDir = tempDir()
    const latePath = join(lateDir, DOUBAO_MODEL_RATES_FILE)
    let releaseLate!: () => void
    const lateGate = new Promise<void>(resolve => { releaseLate = resolve })
    const lateFetcher = (async () => { await lateGate; return jsonResponse(briefPayload) }) as typeof fetch
    const lateUpdated = vi.fn()
    const late = new DoubaoModelRatesService({
      filePath: latePath,
      fetcher: lateFetcher,
      resolveDeviceId: async () => 'dev-1',
      onUpdated: lateUpdated,
    })
    const pending = late.refresh({ cookie: 'sessionid=s', command: 'doubao' })
    late.dispose()
    releaseLate()
    await pending
    expect(late.snapshot()).toBeUndefined()
    expect(existsSync(latePath)).toBe(false)
    expect(lateUpdated).not.toHaveBeenCalled()
    await late.refresh({ cookie: 'sessionid=s', command: 'doubao' })
    expect(late.snapshot()).toBeUndefined()
  })

  it('ignores a corrupt or outdated cache file and heals it on the next refresh', async () => {
    const dir = tempDir()
    const filePath = join(dir, DOUBAO_MODEL_RATES_FILE)
    writeFileSync(filePath, '{not json', 'utf-8')
    expect(new DoubaoModelRatesService({ filePath }).snapshot()).toBeUndefined()
    writeFileSync(filePath, JSON.stringify({ version: 99, fetchedAt: 1, rates: { '9': 'stale' } }), 'utf-8')
    expect(new DoubaoModelRatesService({ filePath }).rateOf('9')).toBeUndefined()
    writeFileSync(filePath, JSON.stringify({ version: 1, fetchedAt: 1, rates: { '9': '' } }), 'utf-8')
    expect(new DoubaoModelRatesService({ filePath }).snapshot()).toBeUndefined()

    const { fetcher } = ratesFetch()
    const healed = new DoubaoModelRatesService({ filePath, fetcher, resolveDeviceId: async () => 'dev-1' })
    await healed.refresh({ cookie: 'sessionid=s', command: 'doubao' })
    expect(readdirSync(dir)).toEqual([DOUBAO_MODEL_RATES_FILE])
    expect(new DoubaoModelRatesService({ filePath }).rateOf('9')).toBe('小额免费')
  })

  it('skips the network read when no CLI device id can be resolved', async () => {
    const dir = tempDir()
    const { fetcher, urls } = ratesFetch()
    const service = new DoubaoModelRatesService({
      filePath: join(dir, DOUBAO_MODEL_RATES_FILE),
      fetcher,
      resolveDeviceId: async () => undefined,
    })
    await service.refresh({ cookie: 'sessionid=s', command: 'doubao' })
    expect(urls).toEqual([])
    expect(service.snapshot()).toBeUndefined()
    expect(existsSync(join(dir, DOUBAO_MODEL_RATES_FILE))).toBe(false)
  })
})

describe('probeDoubaoDeviceId', () => {
  function fakeChild(): { child: ChildProcess; stdout: PassThrough } {
    const emitter = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough }
    emitter.stdout = new PassThrough()
    emitter.stderr = new PassThrough()
    return { child: emitter as unknown as ChildProcess, stdout: emitter.stdout }
  }

  it('parses the device id when doubao auth status exits 0 and forwards the agent env', async () => {
    const { child, stdout } = fakeChild()
    const spawner = vi.fn(() => child)
    const pending = probeDoubaoDeviceId('doubao', {
      spawner: spawner as unknown as typeof spawn,
      resolveExecutable: () => '/fake/doubao',
      env: { DOUBAO_HOME: '/x' },
    })
    await new Promise(resolve => setImmediate(resolve))
    stdout.write('登录成功\n用户 ID：123\n设备 ID：823950516957227\n')
    await new Promise(resolve => setImmediate(resolve))
    child.emit('close', 0)
    await expect(pending).resolves.toBe('823950516957227')
    expect(spawner).toHaveBeenCalledWith('/fake/doubao', ['auth', 'status'], expect.any(Object))
    const spawnOptions = (spawner.mock.calls[0] as unknown[])[2] as { env?: Record<string, string | undefined> }
    expect(spawnOptions.env?.DOUBAO_HOME).toBe('/x')
  })

  it('resolves undefined on a non-zero exit, a missing device line or a missing program', async () => {
    const failed = fakeChild()
    const pendingFailed = probeDoubaoDeviceId('doubao', {
      spawner: (() => failed.child) as unknown as typeof spawn,
      resolveExecutable: () => '/fake/doubao',
    })
    await new Promise(resolve => setImmediate(resolve))
    failed.stdout.write('设备 ID：1\n')
    await new Promise(resolve => setImmediate(resolve))
    failed.child.emit('close', 1)
    await expect(pendingFailed).resolves.toBeUndefined()

    const signedOut = fakeChild()
    const pendingSignedOut = probeDoubaoDeviceId('doubao', {
      spawner: (() => signedOut.child) as unknown as typeof spawn,
      resolveExecutable: () => '/fake/doubao',
    })
    await new Promise(resolve => setImmediate(resolve))
    signedOut.stdout.write('login_required\n')
    await new Promise(resolve => setImmediate(resolve))
    signedOut.child.emit('close', 0)
    await expect(pendingSignedOut).resolves.toBeUndefined()

    const spawner = vi.fn()
    await expect(probeDoubaoDeviceId(undefined, { spawner: spawner as unknown as typeof spawn })).resolves.toBeUndefined()
    await expect(probeDoubaoDeviceId('doubao', {
      spawner: spawner as unknown as typeof spawn,
      resolveExecutable: () => undefined,
    })).resolves.toBeUndefined()
    expect(spawner).not.toHaveBeenCalled()
  })

  it('gives up after the timeout and ignores a late close', async () => {
    vi.useFakeTimers()
    try {
      const { child } = fakeChild()
      const pending = probeDoubaoDeviceId('doubao', {
        spawner: (() => child) as unknown as typeof spawn,
        resolveExecutable: () => '/fake/doubao',
        timeoutMs: 500,
      })
      await vi.advanceTimersByTimeAsync(500)
      await expect(pending).resolves.toBeUndefined()
      child.emit('close', 0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('DoubaoQuotaService model-rate gestures', () => {
  function quotaFetcher(): typeof fetch {
    return (async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.pathname === '/passport/account/info/v2/') {
        return jsonResponse({ code: 0, data: { user_id_str: '123', is_visitor_account: false } })
      }
      if (url.pathname === '/alice/user/launch') {
        return jsonResponse({ code: 0, data: { country: 'CN', config: { web_id: '42', ttwid: 'tw' }, ug_campaign_info: { campaign_group_code: '' } } })
      }
      if (url.pathname === '/alice/commerce/sale/subscription/quota/summary/') {
        return jsonResponse({
          code: 0,
          data: { window_limit_section: { window_limit_groups: [{ feature_group_name: '豆包', window_limits: [{ window_type: 'daily', used_amount: 1, total_amount: 10 }] }] } },
        })
      }
      if (url.pathname === '/alice/commerce/marketing/card/list/') return jsonResponse({ code: 0, data: { cards: [] } })
      if (url.pathname === '/alice/ug/campaign/v3/detail/') return jsonResponse({ code: 0, data: { tasks: [] } })
      return jsonResponse({ code: 0, data: {} })
    }) as typeof fetch
  }

  it('refreshes the model rates after a verified cookie commit', async () => {
    const dir = tempDir()
    const refresh = vi.fn(async () => {})
    const service = new DoubaoQuotaService({
      cookiePath: join(dir, DOUBAO_WEBCOOKIE_FILE),
      fetcher: quotaFetcher(),
      modelRates: { refresh },
      doubaoProgram: () => ({ command: 'doubao', env: { DOUBAO_HOME: '/d' } }),
    })
    expect(await service.paste('sessionid=s; other=1')).toEqual({ state: 'verified' })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith({ cookie: 'sessionid=s; other=1', command: 'doubao', env: { DOUBAO_HOME: '/d' } })
  })

  it('refreshes only on the explicit usage refresh gesture', async () => {
    const dir = tempDir()
    const refresh = vi.fn(async () => {})
    const service = new DoubaoQuotaService({
      cookiePath: join(dir, DOUBAO_WEBCOOKIE_FILE),
      fetcher: quotaFetcher(),
      modelRates: { refresh },
      doubaoProgram: () => ({ command: 'doubao' }),
    })
    await service.paste('sessionid=s')
    expect(refresh).toHaveBeenCalledTimes(1)
    await service.read('doubao')
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenLastCalledWith({ cookie: 'sessionid=s', command: 'doubao' })
    await service.read('doubao', { refresh: true, command: 'doubao', env: { FOO: '1' } })
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(refresh).toHaveBeenLastCalledWith({ cookie: 'sessionid=s', command: 'doubao', env: { FOO: '1' } })
  })

  it('does not refresh without a bound cookie', async () => {
    const dir = tempDir()
    const refresh = vi.fn(async () => {})
    const service = new DoubaoQuotaService({
      cookiePath: join(dir, DOUBAO_WEBCOOKIE_FILE),
      fetcher: quotaFetcher(),
      modelRates: { refresh },
    })
    await service.read('doubao', { refresh: true, command: 'doubao' })
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('AgyUsageService passes the doubao refresh gesture through', () => {
  const doubao: AcpAgentDef = {
    id: 'doubao',
    title: 'Doubao',
    command: 'doubao',
    args: ['acp', 'serve'],
    env: { DOUBAO_HOME: '/h' },
    cwd: '/w',
    allowedCwdRoots: ['/w'],
  }
  const okResult: AgentUsageResult = {
    agentId: 'doubao',
    status: 'ok',
    fetchedAt: 1,
    groups: [{ name: '订阅额度', buckets: [{ id: 'b', name: '豆包', window: 'daily', remainingFraction: 0.5 }] }],
  }

  it('forwards refresh + the agent command on refresh, and nothing on a plain read', async () => {
    const read = vi.fn(async () => ({ result: okResult, cacheable: true }))
    const service = new AgyUsageService({ defOf: () => doubao, doubaoQuota: { read } })
    await service.get('doubao')
    expect(read).toHaveBeenCalledWith('doubao')
    await service.get('doubao', true)
    expect(read).toHaveBeenLastCalledWith('doubao', { refresh: true, command: 'doubao', env: { DOUBAO_HOME: '/h' } })
  })
})

describe('ModelCatalogService Doubao rate overlay', () => {
  const doubao: AcpAgentDef = { id: 'doubao', title: 'Doubao', command: 'doubao', args: ['acp', 'serve'] }
  const rates: Record<string, string> = {
    'person-qwen4-max': '0.47x',
    'seed-lite-7b': '限时优惠 0.01x',
  }

  function catalogAnswer(): unknown[] {
    return [
      {
        configId: 'model',
        name: 'Model',
        category: 'model',
        currentValue: 'person-qwen4-max',
        options: [
          { value: 'person-qwen4-max', name: 'Qwen 4 Max' },
          { value: 'seed-lite-7b', name: '豆包 2.1 Lite' },
          { value: 'own', name: 'Own desc', description: 'agent own' },
          { value: 'no-rate', name: 'No rate' },
        ],
      },
      {
        configId: 'thought_level',
        name: 'Reasoning',
        category: 'thought_level',
        currentValue: 'high',
        options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
      },
    ]
  }

  function catalogHost(overrides: Partial<CatalogHost> = {}): CatalogHost {
    return {
      defOf: id => (id === 'doubao' ? doubao : undefined),
      isAgentDeleted: () => false,
      bridgeForProbe: () => ({ probeConfigOptions: async () => catalogAnswer() }),
      releaseProbe: () => {},
      liveForkCapability: () => undefined,
      patchDef: () => {},
      persistAgents: () => {},
      hub: new EventHub(),
      modelRateOf: (agentId, modelValue) => (agentId === 'doubao' ? rates[modelValue] : undefined),
      ...overrides,
    }
  }

  it('overlays rate tags on the seat catalog without touching the stored catalog', () => {
    const service = new ModelCatalogService(catalogHost())
    service.absorbCatalog('doubao', catalogAnswer())
    const catalog = service.agentCatalog('doubao')
    expect(catalog.variants.map(v => [v.id, v.description])).toEqual([
      ['doubao@person-qwen4-max', '0.47x'],
      ['doubao@seed-lite-7b', '限时优惠 0.01x'],
      ['doubao@own', 'agent own'],
      ['doubao@no-rate', undefined],
    ])
    expect(catalog.currentModel?.description).toBe('0.47x')

    const cached = service.cachedAgentModels('doubao')
    expect(cached?.catalog.model?.choices.map(c => c.description)).toEqual(['0.47x', '限时优惠 0.01x', 'agent own', undefined])
    // The persisted catalog stays exactly what the agent published.
    expect(service.catalogFor('doubao')?.model?.choices.map(c => c.description)).toEqual([undefined, undefined, 'agent own', undefined])
    expect(service.resolveAdapterModel('acp', 'doubao@person-qwen4-max').description).toBe('0.47x')
  })

  it('calls onModelsProbed after a full probe and not after a model-targeted one', async () => {
    const onModelsProbed = vi.fn()
    const service = new ModelCatalogService(catalogHost({ onModelsProbed }))
    await service.probeAgentModels('doubao')
    expect(onModelsProbed).toHaveBeenCalledWith('doubao')
    onModelsProbed.mockClear()
    await service.probeAgentModels('doubao', 'person-qwen4-max')
    expect(onModelsProbed).not.toHaveBeenCalled()
  })

  it('leaves agents without a rate source untouched', () => {
    const service = new ModelCatalogService(catalogHost({ modelRateOf: undefined }))
    service.absorbCatalog('doubao', catalogAnswer())
    expect(service.agentCatalog('doubao').variants[0]?.description).toBeUndefined()
    expect(service.cachedAgentModels('doubao')?.catalog.model?.choices[0]?.description).toBeUndefined()
  })
})
