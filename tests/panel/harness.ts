// Shared harness for the settings-panel clusters: mount the section against a
// fixture store and drive it the way a keyboard user would.
import { createElement } from 'react'
import { act, fireEvent, isInaccessible, queryAllByRole, render, screen, waitFor } from '@testing-library/react'
import { expect, vi } from 'vitest'
import { AcpSettingsSection } from '../../src/client/panel.tsx'
import { AcpStore, type RpcCall } from '../../src/client/store.ts'
import type { AcpAgentDef, AcpDelegateSettings, AgentProbeModelsResult, DelegateSetPayload } from '../../src/protocol.ts'
import { createPanelFixture, type PanelFixture, type PanelFixtureOptions, type PanelPermissionRequest, type PanelRpcCall } from '../panel-fixture.ts'

export async function mountPanel(
  options: PanelFixtureOptions = {},
  extra?: { openSession?: (sessionId: string) => void },
): Promise<PanelFixture> {
  const fixture = createPanelFixture(options)
  await fixture.ready
  render(createElement(AcpSettingsSection, { acp: fixture.store, ...(extra?.openSession === undefined ? {} : { openSession: extra.openSession }) }))
  return fixture
}

/** jsdom has no layout: give triggers and portaled menus real boxes for placement. */
export function stubPopupGeometry(): void {
  const box = (width: number, height: number, top: number): DOMRect => ({
    width, height, top, left: 0, right: width, bottom: top + height, x: 0, y: top, toJSON: () => ({}),
  }) as DOMRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('dwa-tabs-nav') || this.hasAttribute('data-tab-measure') || this.hasAttribute('data-tab-measure-more')) {
      return box(0, 0, 0)
    }
    return this.classList.contains('ntr-nselect-menu') ? box(240, 320, 200) : box(120, 28, 300)
  })
}

export async function click(element: HTMLElement): Promise<void> {
  await act(async () => { fireEvent.click(element) })
}

export async function category(name: string): Promise<void> {
  await click(byRole('button', name, byRole('navigation', 'NTR 设置分类')))
}

export async function detail(name: string, agent = 'CodeBuddy'): Promise<void> {
  await click(byRole('button', name, byRole('navigation', `${agent} 配置`)))
}

export function textbox(name: string): HTMLInputElement {
  return byRole<HTMLInputElement>('textbox', name)
}

/**
 * Cheap, panel-scoped role helpers with a `name` (`byRole` / `queryByRole` /
 * `findByRole` / `allByRole` / `allVisibleByRole`).
 *
 * jsdom re-runs the whole 72 KiB panel stylesheet on every `getComputedStyle`
 * call, and Testing Library's ARIA name algorithm asks for computed styles
 * throughout every candidate's subtree — a single full-tree role query with a
 * name costs hundreds of milliseconds, and `waitFor` polls it repeatedly. These
 * helpers take the role's candidates from Testing Library (no name, no style
 * filter), read the name from DOM attributes/text, and only run `isInaccessible`
 * on the few candidates whose name matched.
 *
 * They are a narrow subset, NOT a drop-in replacement for Testing Library:
 * - Only `includeHidden` and `where` options exist. There is no `exact: false`,
 *   no `pressed` / `expanded` / `checked` / `selected` state filtering (use
 *   `where` on the native attribute; DOM checks do not model implicit ARIA
 *   state), and `findByRole` does not forward `waitFor` options such as
 *   `timeout` (pass a wrapper if a custom bound is needed).
 * - Accessible names cover `aria-labelledby` (including hidden referenced
 *   text), `aria-label`, host `<label>`, visible subtree text, `title` fallback,
 *   `img[alt]`, and `input[type=button|submit|reset]` values. They do not
 *   implement the complete W3C AccName algorithm (e.g. `aria-describedby`,
 *   embedded-control traversal, `<fieldset>/<legend>` naming, and SVG role/title
 *   nuances are not modelled).
 * - Visibility delegates to Testing Library's `isInaccessible` (no local
 *   ancestor shortcut), matching its hidden / aria-hidden / computed-style
 *   rules; stateful RegExp `g` / `y` flags are stripped so candidate matching
 *   cannot leak `lastIndex` across elements.
 */
const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DIV', 'DL', 'FIELDSET', 'FIGCAPTION', 'FIGURE',
  'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV',
  'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'UL',
])

function collapsedName(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

function readableText(node: Node, ignoreHidden = false): string {
  if (node.nodeType === 3) return node.textContent ?? ''
  if (node.nodeType !== 1) return ''
  const element = node as Element
  if (!ignoreHidden && (element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true')) return ''
  const tag = element.tagName.toUpperCase()
  if (tag === 'IMG') return element.getAttribute('alt') ?? ''
  if (tag === 'INPUT') {
    const type = (element.getAttribute('type') ?? 'text').toLowerCase()
    if (type === 'button' || type === 'submit' || type === 'reset') {
      return (element as HTMLInputElement).value ?? ''
    }
  }
  let text = ''
  for (const child of Array.from(element.childNodes)) {
    const part = readableText(child, ignoreHidden)
    if (part === '') continue
    text += child.nodeType === 1 && BLOCK_TAGS.has((child as Element).tagName.toUpperCase()) ? ` ${part} ` : part
  }
  return text
}

function accessibleNameOf(element: Element): string {
  const labelledBy = element.getAttribute('aria-labelledby')
  if (labelledBy !== null) {
    const referenced = labelledBy.trim().split(/\s+/)
      .map(id => element.ownerDocument.getElementById(id))
      .map(node => (node === null ? '' : readableText(node, true)))
      .join(' ')
    if (collapsedName(referenced) !== '') return collapsedName(referenced)
  }
  const ariaLabel = element.getAttribute('aria-label')
  if (ariaLabel !== null && collapsedName(ariaLabel) !== '') return collapsedName(ariaLabel)
  const labels = (element as { labels?: NodeListOf<HTMLLabelElement> | null }).labels
  if (labels !== undefined && labels !== null && labels.length > 0) {
    const text = Array.from(labels).map(label => readableText(label)).join(' ')
    if (collapsedName(text) !== '') return collapsedName(text)
  }
  const content = collapsedName(readableText(element))
  if (content !== '') return content
  return collapsedName(element.getAttribute('title') ?? '')
}

function matchesName(element: Element, name: string | RegExp, matcher: RegExp | null): boolean {
  const actual = accessibleNameOf(element)
  return typeof name === 'string' ? actual === collapsedName(name) : matcher!.test(actual)
}

function isVisibleElement(element: Element): boolean {
  return !isInaccessible(element)
}

interface RoleQueryOptions {
  includeHidden?: boolean
  where?: (element: HTMLElement) => boolean
}

function namedVisible(
  role: string,
  name: string | RegExp,
  root: HTMLElement,
  options: RoleQueryOptions = {},
): HTMLElement[] {
  const matcher = typeof name === 'string'
    ? null
    : name.global || name.sticky
      ? new RegExp(name.source, name.flags.replace(/[gy]/g, ''))
      : name
  return queryAllByRole(root, role as Parameters<typeof queryAllByRole>[1], { hidden: true })
    .filter(element => matchesName(element, name, matcher))
    .filter(element => options.where === undefined || options.where(element))
    .filter(element => options.includeHidden === true || isVisibleElement(element))
}

function describeName(name: string | RegExp): string {
  return typeof name === 'string' ? `"${name}"` : String(name)
}

export function byRole<T extends HTMLElement = HTMLElement>(
  role: string,
  name: string | RegExp,
  root: HTMLElement = document.body,
  options: RoleQueryOptions = {},
): T {
  const visible = namedVisible(role, name, root, options)
  if (visible.length === 0) throw new Error(`Unable to find a visible ${role} named ${describeName(name)}`)
  if (visible.length > 1) throw new Error(`Found ${visible.length} visible ${role}s named ${describeName(name)}`)
  return visible[0] as T
}

export function queryByRole<T extends HTMLElement = HTMLElement>(
  role: string,
  name: string | RegExp,
  root: HTMLElement = document.body,
  options: RoleQueryOptions = {},
): T | null {
  const visible = namedVisible(role, name, root, options)
  if (visible.length > 1) throw new Error(`Found ${visible.length} visible ${role}s named ${describeName(name)}`)
  return (visible[0] as T | undefined) ?? null
}

export async function findByRole<T extends HTMLElement = HTMLElement>(
  role: string,
  name: string | RegExp,
  root: HTMLElement = document.body,
  options: RoleQueryOptions = {},
): Promise<T> {
  return waitFor(() => byRole<T>(role, name, root, options))
}

export function allByRole<T extends HTMLElement = HTMLElement>(
  role: string,
  name: string | RegExp,
  root: HTMLElement = document.body,
  options: RoleQueryOptions = {},
): T[] {
  return namedVisible(role, name, root, options) as T[]
}

export function allVisibleByRole<T extends HTMLElement = HTMLElement>(
  role: string,
  root: HTMLElement = document.body,
  where?: (element: HTMLElement) => boolean,
): T[] {
  return queryAllByRole(root, role as Parameters<typeof queryAllByRole>[1], { hidden: true })
    .filter(element => where === undefined || where(element))
    .filter(isVisibleElement) as T[]
}

export function payloads(fixture: PanelFixture, endpoint: string): unknown[] {
  return fixture.calls.filter(call => call.endpoint === endpoint).map(call => call.payload)
}

export function expectHiddenButMounted(element: HTMLElement): void {
  expect(element.isConnected).toBe(true)
  expect(isInaccessible(element)).toBe(true)
}

export function permission(overrides: Partial<PanelPermissionRequest> = {}): PanelPermissionRequest {
  return {
    type: 'permission/request', requestId: 'ask-edit', sessionId: 'acp-preview', dshSessionId: 'other-chat',
    toolCall: { toolCallId: 'edit-1', title: 'Edit project file' },
    toolName: 'Edit project file', reason: 'Update app.ts', timeoutMode: 'wait',
    options: [
      { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'always', name: 'Always Allow', kind: 'allow_always' },
      { optionId: 'deny', name: 'Reject once', kind: 'reject_once' },
    ],
    ...overrides,
  }
}

/**
 * The delegation-defaults seed: the subagent page's two controls at their own
 * defaults (guidance 开启, a 40-minute silence window that equals the baseline).
 */
export const DELEGATE_BASE: AcpDelegateSettings = {
  guidance: 'on', timeoutMs: 2_400_000, defaultTimeoutMs: 2_400_000,
  toolAvailable: true, restrictAvailable: true,
}

/**
 * One agent's real cached shape: same-name variants told apart ONLY by
 * description, and a process currentValue (`hy4free`) the agent reports while
 * its own list does not include it. Shared by the label read-rule specs and the
 * folded-head specs, so the raw-value path is pinned from both consumers.
 */
export const hy4Catalog = (currentValue: string): AgentProbeModelsResult => ({
  agentId: 'codebuddy', updatedAt: 1,
  catalog: {
    model: {
      configId: 'model', name: 'Model', currentValue,
      choices: [
        { value: 'hy4std', name: 'Hy4 std', description: 'x0.01 credits' },
        { value: 'hy4flash-free', name: 'Hy4 flash', description: 'x0.00 credits' },
        { value: 'hy4flash', name: 'Hy4 flash', description: 'x0.03 credits' },
      ],
    },
  },
})

/** The payloads written to one endpoint. */
export function writes(calls: PanelRpcCall[], endpoint: string): unknown[] {
  return calls.filter(call => call.endpoint === endpoint).map(call => call.payload)
}

/**
 * Mount the settings section with a delegate view the wrapper keeps
 * authoritative: it applies each `ui/delegate-set` patch to its own snapshot and
 * answers with the new view, the same contract the host half honours. Two spec
 * files cover this section, so the stub lives here rather than in either one.
 *
 * The delegation cards open FOLDED (a first visit is a stack of summaries — see
 * `subagent-defaults-fold.spec.ts`, which pins that default). A spec about the
 * axes therefore opens them first with the head's own click. The subagents page
 * is mounted but hidden at this point, so that click is the gesture a user makes
 * one navigation later: it writes no RPC and the fold state is the same.
 * `keepFolded` skips the gesture for the spec that covers the flat state itself.
 */
export async function mountDefaults(
  seed: AcpDelegateSettings,
  options: {
    agents?: AcpAgentDef[]
    failWrite?: boolean
    catalogs?: Record<string, AgentProbeModelsResult | null>
    failProbe?: boolean
    locale?: (zh: string, en: string) => string
    keepFolded?: boolean
  } = {},
): Promise<{ store: AcpStore; calls: PanelRpcCall[] }> {
  const base = createPanelFixture({ agents: options.agents, catalogs: options.catalogs })
  let current = structuredClone(seed)
  const calls: PanelRpcCall[] = []
  const rpc: RpcCall = async (channel, endpoint, payload) => {
    calls.push({ channel, endpoint, payload: structuredClone(payload) })
    if (channel === '/acp' && endpoint === 'ui/delegate') return { ok: true, value: { delegate: structuredClone(current) } }
    if (channel === '/acp' && endpoint === 'agent/probe-models' && options.failProbe === true) {
      return { ok: false, error: { code: 'probe_failed', message: 'catalog probe failed' } }
    }
    if (channel === '/acp' && endpoint === 'ui/delegate-set') {
      if (options.failWrite === true) return { ok: false, error: { code: 'bad_payload', message: 'no' } }
      const patch = structuredClone(payload) as DelegateSetPayload
      const next: AcpDelegateSettings = { ...current }
      if (patch.guidance !== undefined) next.guidance = patch.guidance
      if (patch.timeoutMs !== undefined) next.timeoutMs = patch.timeoutMs
      if (patch.defaultAgent !== undefined) next.defaultAgent = patch.defaultAgent
      if (patch.agentOrder !== undefined) next.agentOrder = [...patch.agentOrder]
      if (patch.agentDefaults !== undefined) {
        const merged = { ...(current.agentDefaults ?? {}) }
        for (const [id, entry] of Object.entries(patch.agentDefaults)) {
          if (entry === null) delete merged[id]
          else merged[id] = entry
        }
        next.agentDefaults = merged
      }
      for (const key of patch.reset ?? []) {
        if (key === 'defaultAgent') next.defaultAgent = current.configured?.defaultAgent
        if (key === 'agentDefaults') next.agentDefaults = current.configured?.agentDefaults ?? {}
        if (key === 'agentOrder') {
          const baseline = current.configured?.agentOrder
          if (baseline === undefined) delete next.agentOrder
          else next.agentOrder = [...baseline]
        }
        if (key === 'guidance') next.guidance = current.configured?.guidance ?? 'off'
        if (key === 'timeoutMs') next.timeoutMs = current.configured?.timeoutMs ?? current.defaultTimeoutMs ?? next.timeoutMs
      }
      // Host view hygiene (delegateSettingsView): an empty map is NO key.
      if (next.agentDefaults !== undefined && Object.keys(next.agentDefaults).length === 0) delete next.agentDefaults
      if (next.agentOrder !== undefined && next.agentOrder.length === 0) delete next.agentOrder
      next.resolvedDefaultAgent = next.defaultAgent ?? next.globalDefaultAgent
      current = next
      return { ok: true, value: { delegate: structuredClone(current) } }
    }
    return base.rpc(channel, endpoint, payload)
  }
  const store = new AcpStore(rpc, options.locale ?? (zh => zh))
  await store.resync()
  render(createElement(AcpSettingsSection, { acp: store }))
  if (options.keepFolded !== true) await expandAllCards()
  return { store, calls }
}

/** The head button of one agent's delegation card (the card's only button). */
function cardHead(agentId: string): HTMLElement {
  const body = document.getElementById(`dwa-delegate-defaults-${agentId}`)
  const head = body?.parentElement?.querySelector<HTMLElement>('.dwa-acc-toggle')
  if (head == null) throw new Error(`no delegation card for ${agentId}`)
  return head
}

/** Open one delegation card, if it is folded. */
export async function expandCard(agentId: string): Promise<void> {
  const head = cardHead(agentId)
  if (head.getAttribute('aria-expanded') === 'false') await click(head)
}

/** Open every delegation card on the page, if any is folded. */
export async function expandAllCards(): Promise<void> {
  for (const head of Array.from(document.querySelectorAll<HTMLElement>('.dwa-acc-head [aria-expanded]'))) {
    if (head.getAttribute('aria-expanded') === 'false') await click(head)
  }
}

/** The default-agent picker (its aria-label is the visible row title). */
export function defaultAgentSelect(): HTMLSelectElement {
  return byRole<HTMLSelectElement>('combobox', '默认子智能体')
}

/** One agent's axis dropdown, addressed by its aria-label. */
export function axisSelect(axis: '思考等级' | '权限', title: string): HTMLSelectElement {
  return byRole<HTMLSelectElement>('combobox', `${axis} · ${title}`)
}

/** One agent's searchable model picker button, addressed by its aria-label prefix. */
export function modelTrigger(title: string, prefix = '模型'): HTMLButtonElement {
  const escaped = `${prefix} · ${title}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return byRole<HTMLButtonElement>('button', new RegExp(`^${escaped}(?:$|:)`))
}

/** Open the searchable model picker and return its portaled menu. */
export async function openModelMenu(title: string, prefix = '模型'): Promise<HTMLElement> {
  stubPopupGeometry()
  await click(modelTrigger(title, prefix))
  return await screen.findByRole('menu')
}

export function optionValues(select: HTMLSelectElement): string[] {
  return Array.from(select.options).map(option => option.value)
}
