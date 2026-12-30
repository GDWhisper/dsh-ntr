/**
 * Read-only Doubao web-session account quota.
 *
 * Doubao CLI has no quota API (neither over ACP nor as a CLI subcommand); its
 * login is a device session. The plan quota lives behind the Doubao website's
 * `/alice/commerce/...` endpoints and needs the web `sessionid` cookie, which
 * the authorization flow captures into its own credential file. This module
 * only reads quota — it never sends a model request.
 *
 * Request shape and endpoints follow the measured implementation in
 * `magpie-plugin-doubao-cli-acp` / `magpie-doubao-work-auth` (MIT).
 */

import {
  DOUBAO_CHECKIN_DETAIL_PATH,
  DOUBAO_CHECKIN_GROUP,
  DOUBAO_QUOTA_BASE,
  DOUBAO_QUOTA_USER_AGENT,
  DOUBAO_WEB_DESKTOP_PARAMS,
  doubaoCampaignGroup,
  doubaoCookiesFromHeader,
  hasDoubaoLoginCookie,
  isDoubaoCampaignMissingError,
  normalizeDoubaoQuota,
  parseDoubaoCheckinDetail,
  type DoubaoWebCookie,
} from '../impl.ts'
import type { AgentUsageDetail, AgentUsageGroup, DoubaoCheckinInfo } from '../protocol.ts'

export interface DoubaoQuotaReadResult {
  groups: AgentUsageGroup[]
  /** Doubao daily check-in summary, when the read-only detail call succeeded. */
  checkin?: DoubaoCheckinInfo
  /** Advisory note for an ok read (e.g. unverified extra entitlement packages). */
  note?: string
  /** Safe https link to the Doubao website quota-detail page, when the server sent one. */
  detailUrl?: string
  /** Per-grant rows with individual expiry times, when the overview lists them. */
  details?: AgentUsageDetail[]
  /** Credential-free failure explanation (already user-readable). */
  error?: string
  /** The web session is no longer valid; the user must authorize again. */
  signIn?: 'expired'
}

export interface DoubaoQuotaReadOptions {
  signal?: AbortSignal
  /** Injected for tests; defaults to the global `fetch`. */
  fetcher?: typeof fetch
  /** Delay between the two attempts of one endpoint; tests pass 0. */
  retryDelayMs?: number
}

class DoubaoQuotaError extends Error {
  signIn?: 'expired'

  constructor(message: string, readonly status = 0, signIn?: 'expired') {
    super(message)
    this.name = 'DoubaoQuotaError'
    if (signIn !== undefined) this.signIn = signIn
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function errorFromPayload(payload: unknown, status: number): DoubaoQuotaError {
  const row = record(payload)
  const said = String(row?.description ?? row?.message ?? row?.msg ?? '').trim()
  const code = Number(row?.error_code ?? row?.code)
  if (code === 13 || /会话过期|请重新登录|login invalid|session expired/i.test(said)) {
    return new DoubaoQuotaError(`豆包网页登录已失效：${said || '请重新登录'}`, 401, 'expired')
  }
  return new DoubaoQuotaError(said !== '' ? said.slice(0, 300) : `豆包接口返回 HTTP ${String(status)}`, status)
}

function messageOf(error: unknown): string {
  return String(error instanceof Error ? error.message : error).slice(0, 300)
}

function describeError(error: unknown): string {
  if (error instanceof DoubaoQuotaError) return error.message.slice(0, 300)
  const raw = messageOf(error)
  return raw === '' ? '豆包额度读取失败。' : `豆包额度读取失败：${raw}`
}

function signInOf(error: unknown): { signIn?: 'expired' } {
  return error instanceof DoubaoQuotaError && error.signIn !== undefined ? { signIn: error.signIn } : {}
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); resolve() }, ms)
    const onAbort = (): void => { cleanup(); reject(new DOMException('cancelled', 'AbortError')) }
    const cleanup = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort) }
    signal?.addEventListener('abort', onAbort, { once: true })
    timer.unref?.()
  })
}

class DoubaoQuotaJar {
  private readonly cookies = new Map<string, DoubaoWebCookie>()

  static from(cookies: readonly DoubaoWebCookie[]): DoubaoQuotaJar {
    const jar = new DoubaoQuotaJar()
    for (const cookie of cookies) {
      jar.cookies.set(`${cookie.domain}|${cookie.path || '/'}|${cookie.name}`, { ...cookie, path: cookie.path || '/' })
    }
    return jar
  }

  headerFor(url: string): string {
    const host = new URL(url).hostname
    const now = Math.floor(Date.now() / 1000)
    const parts: string[] = []
    for (const cookie of this.cookies.values()) {
      const domain = cookie.domain.replace(/^\./, '')
      if (host !== domain && !host.endsWith(`.${domain}`)) continue
      if (cookie.expires > 0 && cookie.expires < now) continue
      parts.push(`${cookie.name}=${cookie.value}`)
    }
    return parts.join('; ')
  }

  absorb(url: string, setCookies: readonly string[]): void {
    const host = new URL(url).hostname
    for (const raw of setCookies) {
      const [pair, ...attrs] = String(raw).split(';')
      const index = pair.indexOf('=')
      if (index < 0) continue
      const name = pair.slice(0, index).trim()
      const value = pair.slice(index + 1).trim()
      if (name === '') continue
      const cookie: DoubaoWebCookie = { name, value, domain: host, path: '/', expires: 0, secure: true }
      for (const attr of attrs) {
        const [key, val = ''] = attr.split('=')
        const normalized = key.trim().toLowerCase()
        if (normalized === 'domain') cookie.domain = val.trim().replace(/^\./, '')
        else if (normalized === 'path') cookie.path = val.trim() || '/'
        else if (normalized === 'max-age') cookie.expires = Math.floor(Date.now() / 1000) + Number(val)
        else if (normalized === 'expires') {
          const at = Date.parse(val)
          if (!Number.isNaN(at)) cookie.expires = Math.floor(at / 1000)
        } else if (normalized === 'secure') cookie.secure = true
      }
      this.cookies.set(`${cookie.domain}|${cookie.path}|${cookie.name}`, cookie)
    }
  }
}

class DoubaoWebQuotaSession {
  private readonly jar: DoubaoQuotaJar
  private readonly fetcher: typeof fetch
  private readonly clientInfo: { webId?: string; deviceId?: string; teaUuid?: string; ttwid?: string } = {}
  private country = ''
  private campaignGroup = ''
  private userId = ''
  private readyAt = 0
  private pending?: Promise<void>

  constructor(cookies: readonly DoubaoWebCookie[], options: { fetcher?: typeof fetch } = {}) {
    this.jar = DoubaoQuotaJar.from(cookies)
    this.fetcher = options.fetcher ?? fetch
  }

  async ready(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted?.()
    if (Date.now() - this.readyAt < 60_000) return
    this.pending ??= this.initialize().finally(() => { this.pending = undefined })
    await this.pending
    signal?.throwIfAborted?.()
  }

  private async initialize(): Promise<void> {
    const identity = await this.json('/passport/account/info/v2/', undefined, undefined, {
      account_sdk_source: 'web',
      sdk_version: '2.2.5',
    })
    const uid = String(identity.user_id_str ?? identity.user_id ?? '')
    if (uid === '' || uid === '0' || identity.is_visitor_account === true) {
      throw new DoubaoQuotaError('豆包网页登录态已失效，请重新绑定网页 Cookie。', 401, 'expired')
    }
    const launch = await this.json('/alice/user/launch', {})
    const launchConfig = record(launch.config) ?? {}
    this.campaignGroup = doubaoCampaignGroup(launch) ?? ''
    this.userId = uid
    const launchWebId = String(launchConfig.web_id ?? launch.web_id ?? '')
    const launchTtwid = String(launchConfig.ttwid ?? launch.ttwid ?? '')
    if (/^[1-9]\d*$/.test(launchWebId)) {
      this.clientInfo.webId = launchWebId
      this.clientInfo.deviceId = launchWebId
      this.clientInfo.teaUuid = launchWebId
    }
    if (launchTtwid !== '') this.clientInfo.ttwid = launchTtwid
    this.country = typeof launch.country === 'string' ? launch.country : ''
    this.readyAt = Date.now()
  }

  private buildUrl(path: string, params: Record<string, unknown> = {}): URL {
    const url = new URL(path, DOUBAO_QUOTA_BASE)
    if (url.origin !== DOUBAO_QUOTA_BASE) throw new Error('请求主机不匹配。')
    const client = this.clientInfo
    url.search = new URLSearchParams({
      ...DOUBAO_WEB_DESKTOP_PARAMS,
      ...(client.webId === undefined ? {} : {
        web_id: client.webId,
        device_id: client.deviceId ?? client.webId,
        tea_uuid: client.teaUuid ?? client.webId,
        ...(client.ttwid === undefined ? {} : { ttwid: client.ttwid }),
        tz_name: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      ...(this.country === '' ? {} : { region: this.country, sys_region: this.country }),
      ...Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => [key, String(value)])),
    }).toString()
    return url
  }

  private async request(
    path: string,
    body: unknown,
    signal?: AbortSignal,
    params?: Record<string, string>,
    extraHeaders?: Record<string, string>,
  ): Promise<Response> {
    const url = this.buildUrl(path, params)
    const connectAbort = new AbortController()
    const connectTimer = setTimeout(() => {
      connectAbort.abort(new Error('连接豆包超时（60 秒没有响应）'))
    }, 60_000)
    const requestSignal = signal === undefined ? connectAbort.signal : AbortSignal.any([signal, connectAbort.signal])
    let response: Response
    try {
      response = await this.fetcher(url, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        signal: requestSignal,
        headers: {
          'Content-Type': 'application/json',
          'Agw-Js-Conv': 'str',
          Origin: DOUBAO_QUOTA_BASE,
          Referer: `${DOUBAO_QUOTA_BASE}/`,
          'User-Agent': DOUBAO_QUOTA_USER_AGENT,
          ...extraHeaders,
          Cookie: this.jar.headerFor(url.href),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } finally {
      clearTimeout(connectTimer)
    }
    const setCookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
    if (setCookies.length > 0) this.jar.absorb(url.href, setCookies)
    if (!response.ok) {
      const contentType = response.headers.get('content-type') ?? ''
      const payload = contentType.includes('json')
        ? await response.json().catch(() => ({})) as Record<string, unknown>
        : { message: (await response.text()).slice(0, 300) }
      const data = record(payload.data)
      const flat = data?.error_code !== undefined
        ? { ...data, message: data.message ?? payload.message }
        : payload
      const error = errorFromPayload(flat, response.status)
      if (error.signIn === undefined && (response.status === 401 || response.status === 403)) {
        error.signIn = 'expired'
      }
      throw error
    }
    return response
  }

  async json(
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    params?: Record<string, string>,
    extraHeaders?: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const response = await this.request(path, body, signal, params, extraHeaders)
    const text = await response.text()
    let result: unknown
    try {
      result = JSON.parse(text)
    } catch {
      throw new DoubaoQuotaError(`豆包返回的不是 JSON：${text.slice(0, 200)}`, 502)
    }
    const envelope = record(result)
    if (envelope === undefined) throw new DoubaoQuotaError('豆包响应格式无法识别。', 502)
    if ((envelope.code !== undefined && envelope.code !== 0) || envelope.message === 'error') {
      const data = record(envelope.data)
      const payload = data?.error_code !== undefined ? data : envelope
      const error = record(payload.error)
      const code = Number(payload.error_code ?? error?.code ?? payload.code)
      const said = String(payload.description ?? error?.message ?? payload.message ?? payload.msg ?? '')
      if (code === 13 || /会话过期|请重新登录|login invalid|session expired/i.test(said)) {
        throw new DoubaoQuotaError(`豆包网页登录已失效：${said || '请重新登录'}`, 401, 'expired')
      }
      throw errorFromPayload({ ...payload, message: said !== '' ? said : payload.message }, 502)
    }
    const data = record(envelope.data)
    if (data === undefined) throw new DoubaoQuotaError('豆包响应缺少 data 字段。', 502)
    return data
  }

  /** Read-only check-in status. Never writes; throws on transport/session errors. */
  async readCheckin(signal?: AbortSignal): Promise<{ info?: DoubaoCheckinInfo; group: string; uid: string }> {
    await this.ready(signal)
    const group = this.campaignGroup !== '' ? this.campaignGroup : DOUBAO_CHECKIN_GROUP
    try {
      const data = await this.json(DOUBAO_CHECKIN_DETAIL_PATH, { campaign_group_code: group }, signal)
      const parsed = parseDoubaoCheckinDetail(data)
      if (parsed === undefined) return { group, uid: this.userId }
      return { ...(parsed.task === undefined ? { info: { state: 'inactive' as const } } : { info: parsed.task.info }), group: parsed.group, uid: this.userId }
    } catch (error) {
      if (isDoubaoCampaignMissingError(error)) return { group, uid: this.userId, info: { state: 'inactive' } }
      throw error
    }
  }
}

export interface DoubaoCheckinStatusReadResult {
  info?: DoubaoCheckinInfo
  group: string
  /** Authenticated account id, used to confirm the throwaway browser is on the same account. */
  uid: string
  error?: string
  signIn?: 'expired'
}

/**
 * Read today's Doubao check-in status over the web session. Purely read-only:
 * never touches any campaign write endpoint.
 */
export async function readDoubaoCheckinStatus(
  cookieHeaderOrCookies: string | readonly DoubaoWebCookie[],
  options: DoubaoQuotaReadOptions = {},
): Promise<DoubaoCheckinStatusReadResult> {
  const cookies: DoubaoWebCookie[] = typeof cookieHeaderOrCookies === 'string'
    ? doubaoCookiesFromHeader(cookieHeaderOrCookies)
    : [...cookieHeaderOrCookies]
  if (!hasDoubaoLoginCookie(cookies)) {
    return { group: DOUBAO_CHECKIN_GROUP, uid: '', error: '网页 Cookie 里没有 sessionid，请重新授权。' }
  }
  const session = new DoubaoWebQuotaSession(cookies, { fetcher: options.fetcher })
  try {
    const { info, group, uid } = await session.readCheckin(options.signal)
    return { ...(info === undefined ? {} : { info }), group, uid }
  } catch (error) {
    const signIn = signInOf(error)
    if (signIn.signIn !== undefined) return { group: DOUBAO_CHECKIN_GROUP, uid: '', error: '豆包网页登录已失效，请重新授权。', signIn: 'expired' }
    const raw = messageOf(error)
    return { group: DOUBAO_CHECKIN_GROUP, uid: '', error: `签到状态读取失败：${raw || '网络异常'}` }
  }
}

/**
 * Read the Doubao plan quota for one web cookie. Never throws: failures come
 * back as `{ error, groups: [] }` (plus `signIn: 'expired'` when the web
 * session died) so the card can explain them in place.
 */
export async function readDoubaoWebQuota(
  cookieHeaderOrCookies: string | readonly DoubaoWebCookie[],
  options: DoubaoQuotaReadOptions = {},
): Promise<DoubaoQuotaReadResult> {
  const cookies: DoubaoWebCookie[] = typeof cookieHeaderOrCookies === 'string'
    ? doubaoCookiesFromHeader(cookieHeaderOrCookies)
    : [...cookieHeaderOrCookies]
  if (!hasDoubaoLoginCookie(cookies)) {
    return { error: '网页 Cookie 里没有 sessionid，请重新登录豆包网页后复制完整 Cookie。', groups: [] }
  }
  const session = new DoubaoWebQuotaSession(cookies, { fetcher: options.fetcher })
  try {
    await session.ready(options.signal)
  } catch (error) {
    if (isAbortError(error)) return { error: '额度读取已取消', groups: [] }
    return { error: describeError(error), groups: [], ...signInOf(error) }
  }
  const retryDelayMs = options.retryDelayMs ?? 400
  const settle = async (path: string, body: Record<string, unknown>): Promise<Record<string, unknown> | undefined> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (options.signal?.aborted === true) throw new DOMException('cancelled', 'AbortError')
      try {
        return await session.json(path, body, options.signal)
      } catch (error) {
        if (signInOf(error).signIn !== undefined) throw error
        if (attempt === 1) return undefined
        await sleep(retryDelayMs, options.signal)
      }
    }
    return undefined
  }
  try {
    const summary = await settle('/alice/commerce/sale/subscription/quota/summary/', { product_line: 'membership' })
    if (summary === undefined) return { error: '额度汇总暂时取不到，稍后会自动重试。', groups: [] }
    const overview = await settle('/alice/commerce/sale/subscription/overview/', { product_line: 'membership' })
    const cards = await settle('/alice/commerce/marketing/card/list/', { status_in: [1, 2, 3, 4], with_limit_status: true })
    const checkin = await session.readCheckin(options.signal).then(
      result => result.info,
      () => undefined,
    )
    const snapshot = normalizeDoubaoQuota(overview ?? {}, summary, cards)
    return {
      groups: snapshot.groups,
      ...(snapshot.note === undefined ? {} : { note: snapshot.note }),
      ...(snapshot.detailUrl === undefined ? {} : { detailUrl: snapshot.detailUrl }),
      ...(snapshot.details === undefined ? {} : { details: snapshot.details }),
      ...(checkin === undefined ? {} : { checkin }),
    }
  } catch (error) {
    if (isAbortError(error)) return { error: '额度读取已取消', groups: [] }
    return { error: describeError(error), groups: [], ...signInOf(error) }
  }
}
