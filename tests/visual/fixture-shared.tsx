/**
 * Real-component visual fixture (GitHub Actions only).
 *
 * The page mounts the checkout's ACTUAL composer components — not a hand-copied
 * markup sample — against a structural fake `AcpStore`/`useSession`. The same
 * file is compiled twice: once from the PR base checkout ("before") and once
 * from the head checkout ("after"), so the only variable is the component code
 * under review. Each entry file supplies the components because the popup moved
 * modules between the two revisions.
 */
import { createRoot } from 'react-dom/client'
import type { ComponentType, ReactNode } from 'react'

export interface FixtureComponents {
  Controls: ComponentType<any>
  Tag: ComponentType<any>
  Menu: ComponentType<any>
  Mode: ComponentType<any>
}

/* ---- Host composer shell (measured subset of InputBar.module.css) ---- */

const HOST_STYLE = `
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  min-height: 100dvh;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family);
}
button, select { appearance: none; font: inherit; color: inherit; }
.stage { display: flex; min-height: 100dvh; align-items: flex-end; padding: 24px 0 16px; }
.composer-root { display: flex; flex-direction: column; align-items: center; width: 100%; padding: 0 8px 4px; }
.card {
  box-sizing: border-box; position: relative; display: flex; flex-direction: column;
  gap: 12px; width: 100%; max-width: min(calc(100% - 16px), 952px);
  padding-top: 8px; border-radius: 28px;
  background: var(--dsw-specific-input-major);
  box-shadow: var(--dsw-elevation-soft);
  font-size: 14px; line-height: 24px;
}
.overlay-anchor { position: absolute; top: 0; left: 0; right: 0; height: 0; }
.draft { min-height: 36px; padding: 4px 8px 0 14px; white-space: pre-wrap; }
.caret { display: inline-block; width: 1px; height: 1.15em; margin-left: 1px; background: var(--dsw-alias-state-business-primary); vertical-align: -0.2em; }
.row {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: 12px; padding: 2px 8px 6px; min-width: 0; container-type: inline-size;
}
.tools, .trailing { display: flex; align-items: center; gap: 12px; min-width: 0; }
.trailing { flex: none; margin-left: auto; }
.add { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border: none; border-radius: 999px; background: var(--dsw-specific-selector); cursor: pointer; }
.permission-seat, .model-seat, .activity { display: flex; align-items: center; min-width: 0; }
.primary { display: grid; place-items: center; flex: none; width: 34px; height: 34px; border: none; border-radius: 999px; background: var(--dsw-alias-button-info-fill); color: var(--dsw-alias-label-on-color); cursor: pointer; transform: translateY(-2px); }
select.old-mode { font-size: 12px; padding: 2px 6px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; max-width: 180px; }
@container (max-width: 560px) { .tools, .trailing { gap: 8px; } }
`

const THEME_STYLE = `
:root {
  --dsw-font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  --dsw-radius-sm: 8px; --dsw-radius-md: 12px; --dsw-radius-lg: 16px;
  --dsw-alias-bg-base: rgb(249, 250, 251);
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.1);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.1);
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-label-primary: rgb(15, 17, 21);
  --dsw-alias-label-secondary: rgb(97, 102, 107);
  --dsw-alias-label-tertiary: rgb(129, 133, 140);
  --dsw-alias-label-caption: rgb(173, 178, 184);
  --dsw-alias-label-dimmed: rgb(173, 178, 184);
  --dsw-alias-label-on-color: #ffffff;
  --dsw-alias-state-business-primary: rgb(65, 118, 230);
  --dsw-alias-state-error-primary: rgb(190, 50, 50);
  --dsw-alias-button-info-fill: rgb(65, 118, 230);
  --dsw-specific-input-major: #ffffff;
  --dsw-specific-selector: rgb(245, 246, 247);
  --dsw-elevation-soft: 0 0 0 0.5px rgba(0, 0, 0, 0.16), 0 4px 16px rgba(0, 0, 0, 0.03), 0 0 24px rgba(0, 0, 0, 0.03);
  --dsw-elevation-prominent: 0 12px 32px rgba(0, 0, 0, 0.18);
  --dsw-menu-surface-fill: rgb(255, 255, 255);
  --dsw-menu-backdrop-filter: blur(20px);
  --dsw-focus-ring-color: rgb(65, 118, 230);
  --ds-font-family-code: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: rgb(21, 21, 23);
  --dsw-alias-bg-layer-1: rgb(35, 35, 36);
  --dsw-alias-bg-layer-2: rgb(44, 44, 46);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-label-primary: rgb(249, 250, 251);
  --dsw-alias-label-secondary: rgb(207, 211, 214);
  --dsw-alias-label-tertiary: rgb(173, 178, 184);
  --dsw-alias-label-caption: rgb(129, 133, 140);
  --dsw-alias-label-dimmed: rgb(129, 133, 140);
  --dsw-alias-label-on-color: #ffffff;
  --dsw-alias-state-business-primary: rgb(122, 170, 255);
  --dsw-alias-state-error-primary: rgb(248, 113, 113);
  --dsw-alias-button-info-fill: rgb(122, 170, 255);
  --dsw-specific-input-major: rgb(44, 44, 46);
  --dsw-specific-selector: rgb(53, 54, 56);
  --dsw-elevation-soft: 0 0 0 0.5px rgba(255, 255, 255, 0.14), 0 4px 16px rgba(0, 0, 0, 0.2), 0 0 24px rgba(0, 0, 0, 0.2);
  --dsw-elevation-prominent: 0 12px 32px rgba(0, 0, 0, 0.6);
  --dsw-menu-surface-fill: rgb(44, 44, 46);
  --dsw-menu-backdrop-filter: blur(20px);
  --dsw-focus-ring-color: rgb(122, 170, 255);
}
`

const ICON_PLUS = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 2.5v11M2.5 8h11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`
const ICON_SEND = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8.3125 0.980183C8.66767 1.0531 8.97902 1.20418 9.2627 1.43233C9.48724 1.61297 9.73029 1.85793 9.97949 2.10714L14.707 6.83468L13.293 8.24874L9 3.95577V15.0417H7V3.95577L2.70703 8.24874L1.29297 6.83468L6.02051 2.10714C6.26971 1.85793 6.51277 1.61297 6.7373 1.43233C6.97662 1.23986 7.28445 1.04402 7.6875 0.980183C7.8973 0.947006 8.1031 0.95516 8.3125 0.980183Z" fill="currentColor"/></svg>`

/* ---- Roster + per-agent catalogs ---- */

interface Variant {
  key: string
  agentId?: string
  choice?: Record<string, unknown>
  catalog?: Record<string, unknown>
  locked?: boolean
  agentsLoaded?: boolean
  long?: boolean
}

const ROSTER = [
  { id: 'claude', title: 'Claude Code', command: 'claude-code-acp' },
  { id: 'codex', title: 'Codex', command: 'codex-acp' },
  { id: 'gemini', title: 'Gemini CLI', command: 'gemini --experimental-acp' },
  { id: 'codebuddy', title: 'CodeBuddy Code', command: 'codebuddy --acp' },
  { id: 'pi', title: 'Pi', command: 'pi-acp' },
  { id: 'agy', title: 'Antigravity CLI', command: 'agy --acp' },
].map(agent => ({ ...agent, args: [], allowedCwdRoots: ['/workspace'], state: 'ready', liveSessions: [] }))

function catalog(agentId: string, title: string, options: {
  models: Array<[string, string]>
  efforts?: Array<[string, string]>
  current?: string
  unknown?: boolean
  modes?: Array<[string, string]>
  currentMode?: string
  extras?: Array<{ configId: string; name: string; currentValue?: string; kind?: 'boolean'; choices?: Array<[string, string]> }>
}): Record<string, unknown> {
  const current = options.current ?? options.models[0]![0]
  const reasoning = options.efforts === undefined ? undefined : {
    efforts: options.efforts.map(([id, name]) => ({ id, name })),
    defaultEffort: options.efforts[0]![0],
  }
  return {
    agentId,
    title,
    base: { id: agentId, name: `${title} · ${options.models[0]![1]}` },
    variants: options.models.map(([id, name]) => ({ id, name })),
    currentModel: { value: current, name: options.models.find(([id]) => id === current)?.[1] ?? current },
    ...reasoning === undefined ? {} : { reasoning },
    ...options.unknown === true ? {} : {
      reasoningByModel: Object.fromEntries(options.models.map(([id]) => [id, reasoning ?? { efforts: [] }])),
    },
    ...options.modes === undefined ? {} : {
      mode: { currentValue: options.currentMode, choices: options.modes.map(([id, name]) => ({ id, name })) },
    },
    ...options.extras === undefined ? {} : {
      extras: options.extras.map(extra => ({
        configId: extra.configId,
        name: extra.name,
        ...extra.kind === undefined ? {} : { kind: extra.kind },
        ...extra.currentValue === undefined ? {} : { currentValue: extra.currentValue },
        choices: (extra.choices ?? []).map(([id, name]) => ({ id, name })),
      })),
    },
    probed: true,
  }
}

const CATALOGS: Record<string, Record<string, unknown>> = {
  claude: catalog('claude', 'Claude Code', {
    models: [['claude-sonnet-4-5', 'Sonnet 4.5'], ['claude-opus-4-5', 'Opus 4.5']],
    efforts: [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']],
    modes: [['default', 'Default'], ['plan', 'Plan'], ['acceptEdits', 'Accept edits']],
    currentMode: 'acceptEdits',
    extras: [{ configId: 'max_tokens', name: 'Max output tokens', currentValue: '8192', choices: [['4096', '4K'], ['8192', '8K'], ['16384', '16K']] }],
  }),
  codex: catalog('codex', 'Codex', {
    models: [['gpt-5.1-codex', 'GPT-5.1 Codex'], ['gpt-5.1-codex-mini', 'GPT-5.1 Codex mini']],
    efforts: [['minimal', 'Minimal'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']],
    modes: [['read-only', 'Read only'], ['workspace-write', 'Workspace write'], ['danger-full-access', 'Full access']],
    currentMode: 'workspace-write',
  }),
  gemini: catalog('gemini', 'Gemini CLI', {
    models: [['gemini-2.5-pro', 'Gemini 2.5 Pro'], ['gemini-2.5-flash', 'Gemini 2.5 Flash']],
    efforts: [['low', 'Low'], ['high', 'High']],
    modes: [['default', 'Default'], ['autoEdit', 'Auto edit'], ['yolo', 'YOLO']],
    currentMode: 'default',
    extras: [{ configId: 'sandbox', name: 'Sandbox', kind: 'boolean', currentValue: 'true' }],
  }),
  codebuddy: catalog('codebuddy', 'CodeBuddy Code', {
    models: [['codebuddy-pro', 'CodeBuddy Pro']],
    modes: [['always-ask', 'Always Ask'], ['accept-edits', 'Accept Edits'], ['bypass', 'Bypass Permissions']],
    currentMode: 'accept-edits',
  }),
  pi: catalog('pi', 'Pi', {
    models: [['pi-max', 'Pi Max'], ['pi-mini', 'Pi Mini']],
    efforts: [['off', 'Off'], ['on', 'On']],
    extras: [{ configId: 'thinking_budget', name: 'Thinking budget', currentValue: '2048', choices: [['1024', '1K'], ['2048', '2K'], ['4096', '4K']] }],
  }),
  agy: catalog('agy', 'Antigravity CLI', {
    models: [['gemini-4-hydrogen', 'Gemini 4 Hydrogen'], ['gemini-4-oxygen', 'Gemini 4 Oxygen']],
    efforts: [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']],
    modes: [['auto', 'Auto'], ['plan', 'Plan']],
    currentMode: 'auto',
    extras: [{ configId: 'artifact_dir', name: 'Artifact directory', currentValue: 'artifacts', choices: [['artifacts', 'artifacts'], ['out', 'out']] }],
  }),
  long: catalog('codex', 'Codex', {
    models: [['gpt-5.1-codex-max-super-long-context-preview', 'GPT-5.1 Codex Max Super Long Context Preview']],
    efforts: [['high', 'High']],
    modes: [['read-only', 'Read only'], ['workspace-write', 'Workspace write']],
    currentMode: 'workspace-write',
    extras: [{ configId: 'max_tokens', name: 'Max output tokens', currentValue: '8192', choices: [['4096', '4K'], ['8192', '8K']] }],
  }),
}

const VARIANTS: Record<string, Variant> = {
  claude: { key: 'claude', agentId: 'claude', catalog: CATALOGS.claude, choice: { agentId: 'claude', modelId: 'claude@claude-sonnet-4-5', effort: 'high', mode: 'acceptEdits', extraConfigs: { max_tokens: '8192' } } },
  codex: { key: 'codex', agentId: 'codex', catalog: CATALOGS.codex, choice: { agentId: 'codex', modelId: 'codex@gpt-5.1-codex', effort: 'medium', mode: 'workspace-write' } },
  gemini: { key: 'gemini', agentId: 'gemini', catalog: CATALOGS.gemini, choice: { agentId: 'gemini', modelId: 'gemini@gemini-2.5-pro', effort: 'high', mode: 'default', extraConfigs: { sandbox: true } } },
  codebuddy: { key: 'codebuddy', agentId: 'codebuddy', catalog: CATALOGS.codebuddy, choice: { agentId: 'codebuddy', modelId: 'codebuddy@codebuddy-pro', mode: 'accept-edits' } },
  pi: { key: 'pi', agentId: 'pi', catalog: CATALOGS.pi, choice: { agentId: 'pi', modelId: 'pi@pi-max', effort: 'on', extraConfigs: { thinking_budget: '2048' } } },
  agy: { key: 'agy', agentId: 'agy', catalog: CATALOGS.agy, choice: { agentId: 'agy', modelId: 'agy@gemini-4-hydrogen', effort: 'medium', mode: 'auto', extraConfigs: { artifact_dir: 'artifacts' } } },
  long: { key: 'long', agentId: 'codex', catalog: CATALOGS.long, choice: { agentId: 'codex', modelId: 'codex@gpt-5.1-codex-max-super-long-context-preview', effort: 'high', mode: 'workspace-write' }, long: true },
  locked: { key: 'locked', agentId: 'agy', catalog: CATALOGS.agy, locked: true, choice: { agentId: 'agy', modelId: 'agy@gemini-4-oxygen', effort: 'high', mode: 'plan', locked: true } },
  empty: { key: 'empty' },
  unloaded: { key: 'unloaded', agentsLoaded: false },
}

function makeStore(variant: Variant, lang: 'zh' | 'en'): any {
  const agentId = variant.agentId
  const agents = variant.agentsLoaded === false ? [] : variant.key === 'empty' ? [] : ROSTER
  const snapshot: any = {
    open: false, localeRev: 0, stream: 'live',
    agents, agentsLoaded: variant.agentsLoaded !== false,
    deletedAgentIds: [], sessions: [], blocks: [], permissions: [], elicitations: [], busy: false,
    saveBanners: [], logs: [], logUnread: 0,
    defaultAgent: agentId,
    detectedAgents: agentId === undefined ? [] : [{ id: agentId }],
    detecting: false,
    modelCatalogs: {}, seatCatalogs: agentId === undefined || variant.catalog === undefined ? {} : { [agentId]: variant.catalog },
    probingModels: {}, probeErrors: {}, agentUsage: {}, loadingAgentUsage: {},
    chatSessions: [], chatSessionsFor: 's1', burstStats: {},
    tagHalo: { mode: 'pulse', speed: 'normal' },
    skillsMcpEnabled: false,
    saveGate: { status: 'idle' },
    acpMode: { s1: true },
    subagents: {}, subagentDetails: {}, agentSkills: {},
    chatBoundAgent: agentId === undefined ? {} : { s1: agentId },
    chatLockedAgent: variant.locked === true && agentId !== undefined ? { s1: agentId } : {},
    chatPendingLock: {}, agentLockReveal: {},
    chatChoice: variant.choice === undefined ? {} : { s1: variant.choice },
    seatDiag: '', permissionSeatDiag: '', slashDiag: '', chatTranscripts: {},
  }
  return {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    label: (zh: string, en: string) => lang === 'zh' ? zh : en,
    loadChatSessions: () => Promise.resolve(),
    loadAgentCatalog: () => Promise.resolve(),
    resync: () => Promise.resolve(),
    probeModels: () => Promise.resolve(),
    bindChatAgent: () => Promise.resolve(),
    setChatSessionModel: () => Promise.resolve(),
    setChatSessionEffort: () => Promise.resolve(),
    setChatSessionConfig: () => Promise.resolve(),
    setChatSessionMode: () => Promise.resolve(),
    refreshLocale: () => {},
  }
}

/* ---- The page ---- */

function Fixture(props: { components: FixtureComponents; variant: Variant; lang: 'zh' | 'en' }): ReactNode {
  const { components, variant, lang } = props
  const store = makeStore(variant, lang)
  const sessionId = 's1'
  const useSession = (select: (snapshot: any) => unknown) => select({ running: false, pendingSubmissions: [], blank: true })
  const face = { acp: store, sessionId, useSession, faceFor: () => undefined }
  const { Controls, Tag, Menu, Mode } = components
  return (
    <div className="stage">
      <div className="composer-root">
        <div className="card" data-composer-card>
          <div className="overlay-anchor">
            <Tag {...face} />
            <Menu {...face} />
          </div>
          <div className="draft">让 agent 继续处理这个仓库。<span className="caret" /></div>
          <div className="row" data-control-row>
            <div className="tools">
              <button type="button" className="add" aria-label={lang === 'zh' ? '命令' : 'Commands'} dangerouslySetInnerHTML={{ __html: ICON_PLUS }} />
              <div className="permission-seat" data-permission-seat><Mode {...face} /></div>
            </div>
            <div className="trailing">
              <div className="model-seat" data-model-seat><Controls {...face} /></div>
              <div className="activity" />
              <button type="button" className="primary" data-send aria-label={lang === 'zh' ? '发送' : 'Send'} dangerouslySetInnerHTML={{ __html: ICON_SEND }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function clickByText(label: string): boolean {
  const button = [...document.querySelectorAll<HTMLElement>('button[role="menuitem"]')]
    .find(element => (element.textContent ?? '').trim().startsWith(label))
  if (button === undefined) return false
  button.click()
  return true
}

/** Drive the requested popup state, then expose a ready marker for Playwright. */
function interact(view: string, after: boolean): void {
  const click = (selector: string): boolean => {
    const element = document.querySelector<HTMLElement>(selector)
    if (element === null) return false
    element.click()
    return true
  }
  if (after) {
    if (view === 'mode') { click('[data-ntr-selector="mode"]'); return }
    if (view === 'root' || view === 'model' || view === 'effort' || view === 'agent' || view === 'advanced') {
      if (!click('[data-ntr-selector="model"]')) return
      setTimeout(() => {
        if (view === 'root') return
        const label = view === 'model' ? '模型' : view === 'effort' ? '推理等级' : view === 'agent' ? '智能体' : '高级配置'
        const english = document.documentElement.dataset.lang === 'en'
        const fallback = view === 'model' ? 'Model' : view === 'effort' ? 'Effort' : view === 'agent' ? 'Agent' : 'Advanced'
        clickByText(english ? fallback : label)
      }, 30)
    }
  } else if (view === 'menu') {
    // The old UI opens one axis at a time from its chips; the agent base chip is
    // the rightmost one and is the closest analogue of the new root.
    const chips = [...document.querySelectorAll<HTMLElement>('.ntr-acp-chip')]
    chips[chips.length - 1]?.click()
  }
}

export function mountFixture(components: FixtureComponents, after: boolean): void {
  const params = new URLSearchParams(window.location.search)
  const variant = VARIANTS[params.get('agent') ?? 'claude'] ?? VARIANTS.claude
  const view = params.get('view') ?? 'closed'
  const theme = params.get('theme') ?? 'light'
  const lang = params.get('lang') === 'en' ? 'en' : 'zh'
  document.documentElement.dataset.lang = lang
  if (theme === 'dark') document.body.dataset.dsDarkTheme = ''
  document.documentElement.setAttribute('data-ntr-acp', '')
  const style = document.createElement('style')
  style.textContent = THEME_STYLE + HOST_STYLE
  document.head.appendChild(style)
  const root = createRoot(document.getElementById('root')!)
  root.render(<Fixture components={components} variant={variant} lang={lang} />)
  // A locked conversation starts its shatter ceremony on this fresh page; the
  // trigger refuses input until the pixels agree with the new state, so the
  // locked screenshots wait for the hand-off to finish before opening a pane.
  const delay = variant.locked === true ? 700 : 60
  setTimeout(() => {
    interact(view, after)
    setTimeout(() => { document.documentElement.dataset.fixtureReady = '1' }, 220)
  }, delay)
}
