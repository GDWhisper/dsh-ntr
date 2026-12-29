/**
 * 「添加智能体」as three steps: 选择智能体 → 安装并连接 → 登录并完成.
 *
 * Why a wizard: the old add page put ONE click (一键安装) in front of a form
 * that still had to be saved by hand, so "installed" never meant "added" and
 * nothing said what came next. Here the single primary button of step 2 runs
 * the whole chain — install (only when the host has a verified command, shown
 * verbatim first) → re-detect → save — and the done card offers the login the
 * user would otherwise have to discover in the roster.
 *
 * Adding and logging in are two separate things. A program already on this
 * machine was very likely signed in from the user's own terminal long before
 * this plugin existed, and the protocol cannot say whether it was — so a save
 * lands on the done card and the login entry there is the user's own click.
 * Nothing probes and nothing pushes a login form on its own. A preset that is
 * already on the machine skips step 2's button altogether: step 1 offers 添加
 * (the chain with default settings) and 编辑 (the same step, titled and saving
 * as an edit).
 *
 * What this file never does: compose an install command (the host resolves it;
 * the browser echoes the line it displayed), probe login methods outside the
 * user's click on 登录, or start anything on mount.
 */
import { useEffect, useRef, useState } from 'react'

import type { ActiveTurnView, AgentInstallResult, AgentSaveMode, DetectedAgentInfo } from '../../protocol.ts'
import { isAbsolutePathLike, splitCommandLine } from '../acp-ui.tsx'
import { AGENT_ID_PATTERN } from '../agent-id.ts'
import { copyTextToClipboard } from '../clipboard.ts'
import { LoginMethods, readingLoginMethodsLabel } from '../login-panel.tsx'
import { saveGateIsAvailable, type AcpStore } from '../store.ts'
import { AddPicker, presetStatus, type PresetStatus } from './add-picker.tsx'
import { AgentIconField } from './agent-icon-field.tsx'
import type { AgentForm } from './form.ts'
import { buildPayload, iconInvalid as iconValueInvalid, initialForm } from './form.ts'
import { useUi } from './shared.ts'

type Step = 1 | 2 | 3
type StepKey = 'install' | 'detect' | 'save'
type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'warn'

interface RunStep {
  key: StepKey
  label: string
  status: StepStatus
  note?: string
}

/**
 * `idle` = nothing ran yet. `running` covers the whole install → detect → save
 * chain; every other phase is where it stopped and what the user can do next.
 */
type Phase = 'idle' | 'running' | 'installed' | 'failed' | 'notfound' | 'confirm' | 'deferred'

interface Run {
  phase: Phase
  steps: RunStep[]
  install?: AgentInstallResult
  saveError?: string
  confirm?: ActiveTurnView[]
  /** The host can queue this save behind the running turns (absent / false on an older half). */
  canDefer?: boolean
}

/** The from-scratch seed: no preset, no tested default. */
const NEW_AGENT_SEED: DetectedAgentInfo = { id: '', name: '', detected: false, defaultCommand: '', defaultArgs: [] }

const STEP_ICON: Record<StepStatus, string> = { pending: '', running: '', done: '✓', failed: '✕', warn: '!' }

function withStep(run: Run, key: StepKey, status: StepStatus, note?: string): Run {
  return {
    ...run,
    steps: run.steps.map(step => (step.key === key ? { ...step, status, ...(note === undefined ? {} : { note }) } : step)),
  }
}

/** A chain with a step in flight: no second gesture may start or continue one. */
const isBusy = (run: Run): boolean => run.steps.some(step => step.status === 'running')

/**
 * The chain step 2 will run, all pending: what the idle progress card previews.
 * A from-scratch agent has nothing to install or detect, so it only saves.
 */
function planSteps(acp: AcpStore, custom: boolean, status: PresetStatus | undefined): RunStep[] {
  const save: RunStep = { key: 'save', label: acp.label('保存配置并启用', 'Save the settings and enable'), status: 'pending' }
  if (custom) return [save]
  const installNote = status === 'missing'
    ? undefined
    : status === 'manual'
      ? acp.label('还没找到程序，跳过安装', 'Program not found; skipping the install')
      : acp.label('已在这台电脑上找到，无需安装', 'Found on this machine; no install needed')
  return [
    {
      key: 'install',
      label: status === 'missing' ? acp.label('运行安装命令', 'Run the install command') : acp.label('确认程序可用', 'Confirm the program is available'),
      status: 'pending',
      ...(installNote === undefined ? {} : { note: installNote }),
    },
    { key: 'detect', label: acp.label('检测程序', 'Detect the program'), status: 'pending' },
    save,
  ]
}

export interface AddWizardProps {
  acp: AcpStore
  /** The presets that are not configured yet (`partitionAgents().available`). */
  available: readonly DetectedAgentInfo[]
  /** Leave the add page (back to the roster). */
  onDone: () => void
}

/** The fields a new agent needs (incl. the optional icon); the rest stays in the roster row's「高级」tab. */
function ConnectionFields({ acp, form, patch, custom, idValid, idTaken, idDeleted, cwdInvalid, namePlaceholder, disabled = false }: {
  acp: AcpStore
  form: AgentForm
  patch: (next: Partial<AgentForm>) => void
  custom: boolean
  idValid: boolean
  idTaken: boolean
  idDeleted: boolean
  cwdInvalid: boolean
  namePlaceholder: string
  /** The chain is running: the fields must not change under the save it ends with. */
  disabled?: boolean
}) {
  const parsed = splitCommandLine(form.commandLine)
  const preview = parsed.command === ''
    ? acp.label('填整条命令，例如：codebuddy --acp', 'Type the whole command, e.g. codebuddy --acp')
    : `${acp.label('程序', 'Program')}: ${parsed.command}` + (parsed.args.length === 0 ? '' : `　${acp.label('参数', 'Arguments')}: ${parsed.args.join(' ')}`)
  return (
    <>
      {custom && (
        <div className="dwa-form-col">
          <label className="dwa-form-label">{acp.label('Agent ID（唯一标识，创建后不可改）', 'Agent ID (unique, immutable after creation)')}</label>
          <input
            className="dwa-input dwa-input-mono"
            aria-label={acp.label('Agent ID', 'Agent ID')}
            value={form.agentId}
            disabled={disabled}
            onChange={e => patch({ agentId: e.target.value })}
            placeholder="e.g. my-agent"
          />
          <span className={idValid && !idTaken && !idDeleted ? 'dwa-hint' : 'dwa-error'}>
            {idDeleted
              ? acp.label('该 id 在本次运行中不可复用，需重启宿主或换一个 id。', 'This id cannot be reused during this run. Restart the host or choose another id.')
              : idTaken
                ? acp.label('该 ID 已被现有 Agent 占用。', 'This id is already taken by a configured agent.')
                : idValid
                  ? acp.label('小写字母或数字开头，可用 a-z 0-9 . _ -，最长 64 字符。', 'Starts with a lowercase letter or digit; a-z 0-9 . _ - allowed; max 64 chars.')
                  : acp.label('ID 格式不合法：小写字母或数字开头，可用 a-z 0-9 . _ -。', 'Invalid id: start with a lowercase letter or digit; only a-z 0-9 . _ - allowed.')}
          </span>
        </div>
      )}
      <div className="dwa-form-col">
        <label className="dwa-form-label">{acp.label('显示名', 'Display Name')}</label>
        <input
          className="dwa-input"
          aria-label={acp.label('显示名', 'Display Name')}
          value={form.title}
          disabled={disabled}
          onChange={e => patch({ title: e.target.value })}
          placeholder={namePlaceholder}
        />
      </div>
      <div className="dwa-form-col">
        <AgentIconField
          acp={acp}
          agentId={form.agentId.trim() === '' ? 'custom' : form.agentId.trim()}
          title={form.title.trim() === '' ? namePlaceholder : form.title.trim()}
          value={form.icon}
          onChange={icon => patch({ icon })}
          disabled={disabled}
        />
      </div>
      <div className="dwa-form-col">
        <label className="dwa-form-label">{acp.label('启动命令（程序 + 参数）', 'Launch Command (program + arguments)')}</label>
        <input
          className="dwa-input dwa-input-mono"
          aria-label={acp.label('启动命令（程序 + 参数）', 'Launch Command (program + arguments)')}
          value={form.commandLine}
          disabled={disabled}
          onChange={e => patch({ commandLine: e.target.value })}
          placeholder="e.g. codebuddy --acp"
        />
        <span className="dwa-hint">{preview}</span>
        <span className="dwa-hint">{acp.label('含空格的程序路径请加引号。', 'Quote the program path if it contains spaces.')}</span>
      </div>
      <div className="dwa-form-col">
        <label className="dwa-form-label">{acp.label('工作空间根目录', 'Workspace Roots')}</label>
        <input
          className="dwa-input"
          aria-label={acp.label('工作空间根目录', 'Workspace Roots')}
          value={form.cwd}
          disabled={disabled}
          onChange={e => patch({ cwd: e.target.value })}
          placeholder={acp.label('默认 ~/.dsh/dsh-ntr/workspaces', 'Default: ~/.dsh/dsh-ntr/workspaces')}
        />
        {cwdInvalid
          ? <span className="dwa-error">{acp.label('必须是绝对路径（如 /work 或 C:\\work）', 'Must be an absolute path (e.g. /work or C:\\work)')}</span>
          : <span className="dwa-hint">{acp.label('聊天使用会话工作区；此处用于直连会话或宿主未提供工作区时。', 'Chats use their session workspace; this applies to direct sessions or when the host provides no workspace.')}</span>}
      </div>
    </>
  )
}

/** The exact line the host will run, with the copy key inside the block. */
function CommandBlock({ acp, command, copied, onCopy }: {
  acp: AcpStore
  command: string
  copied: 'copied' | 'denied' | undefined
  onCopy: () => void
}) {
  return (
    <>
      <div className="dwa-login-command">
        <pre className="dwa-login-command-text">{command}</pre>
        <button type="button" className="dwa-btn" aria-label={acp.label('复制命令', 'Copy command')} onClick={onCopy}>
          {copied === 'copied' ? acp.label('已复制', 'Copied') : acp.label('复制', 'Copy')}
        </button>
      </div>
      {copied === 'denied' && (
        <div className="dwa-error">{acp.label('复制失败：浏览器拒绝了剪贴板访问。', 'Copy failed: the browser denied clipboard access.')}</div>
      )}
    </>
  )
}

export function AddWizard({ acp, available, onDone }: AddWizardProps) {
  const ui = useUi(acp)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [picked, setPicked] = useState<DetectedAgentInfo | undefined>(undefined)
  const [step, setStep] = useState<Step>(1)
  const [draft, setDraft] = useState<{ id: string; form: AgentForm } | undefined>(undefined)
  const [run, setRun] = useState<Run>({ phase: 'idle', steps: [] })
  const [stage, setStage] = useState<'login' | 'done'>('login')
  /** Step 2 was entered through 编辑: the page is titled as an edit and its button saves, instead of the quick add's 添加. */
  const [editMode, setEditMode] = useState(false)
  /** The done card's 登录 was clicked and its probe has not landed yet. */
  const [loginRequested, setLoginRequested] = useState(false)
  const [copied, setCopied] = useState<'copied' | 'denied' | undefined>(undefined)

  /** Bumped by every new gesture and on unmount: a late answer for an older one is dropped. */
  const generation = useRef(0)
  const runRef = useRef(run)
  const heading = useRef<HTMLHeadingElement | null>(null)
  const root = useRef<HTMLDivElement | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const commit = (next: Run): void => { runRef.current = next; setRun(next) }
  const alive = (token: number): boolean => token === generation.current

  useEffect(() => () => { generation.current++ }, [])
  useEffect(() => () => { if (copyTimer.current !== undefined) clearTimeout(copyTimer.current) }, [])
  // A step (or its stage) change is a context change: focus the new heading so a
  // keyboard or screen-reader user lands inside it, not on the button that is
  // gone. Going back to step 1 puts focus on the card that is still selected.
  const previousStep = useRef<Step>(1)
  useEffect(() => {
    if (step > 1) heading.current?.focus()
    else if (previousStep.current > 1) root.current?.querySelector<HTMLElement>('.dwa-pick-card[aria-pressed="true"]')?.focus()
    previousStep.current = step
  }, [step, stage])

  const custom = selectedId === ''
  // The LIVE roster entry is the truth; the click-time snapshot only covers an
  // entry a re-detect no longer reports.
  const live = selectedId === null
    ? undefined
    : custom
      ? NEW_AGENT_SEED
      : ui.detectedAgents.find(info => info.id === selectedId) ?? picked
  const view = live === undefined || selectedId === null
    ? null
    : { live, form: draft?.id === selectedId ? draft.form : initialForm(live, undefined) }
  const patch = (next: Partial<AgentForm>): void => {
    if (view === null || selectedId === null) return
    setDraft({ id: selectedId, form: { ...view.form, ...next } })
  }
  // The chain can run for minutes (a global npm install) and the save happens at
  // its END, so the payload is built from the form as it is then.
  const viewRef = useRef(view)
  useEffect(() => { viewRef.current = view })

  const trimmedId = view?.form.agentId.trim() ?? ''
  // Once the save landed the id IS the new agent's own: it must not read as
  // "taken" on the card that just created it.
  const saved = run.phase === 'installed'
  const idValid = !custom || AGENT_ID_PATTERN.test(trimmedId)
  const idTaken = custom && !saved && trimmedId !== '' && ui.agents.some(agent => agent.id === trimmedId)
  const idDeleted = custom && !saved && trimmedId !== '' && ui.deletedAgentIds.includes(trimmedId)
  const cwdInvalid = view !== null && view.form.cwd.trim() !== '' && !isAbsolutePathLike(view.form.cwd.trim())
  const iconInvalid = view !== null && iconValueInvalid(view.form.icon)
  const commandEmpty = view !== null && splitCommandLine(view.form.commandLine).command === ''
  const incomplete = commandEmpty || !idValid || idTaken || idDeleted || cwdInvalid || iconInvalid
  const agentId = custom ? trimmedId : (view?.live.id ?? '')
  const customName = acp.label('我的 Agent', 'My Agent')
  const name = view === null ? '' : custom ? (view.form.title.trim() || customName) : view.live.name
  const status = view === null || custom ? undefined : presetStatus(view.live)
  const needsInstall = status === 'missing'
  const installCommand = view?.live.install?.command ?? ''
  const running = isBusy(run)
  // The fields are disabled while the chain runs (the save at its end reads
  // them) and gone once the write has left this card — held, awaiting
  // confirmation or saved: an edit there would never be written, and the
  // roster row's「管理」is where a saved agent is changed.
  const frozen = run.phase === 'installed' || run.phase === 'deferred' || run.phase === 'confirm'
  // The chain is past the install step without finding the program: nothing will
  // run any more, so the card must stop promising that it will.
  const chainPassed = run.phase === 'notfound' || run.phase === 'installed' || run.phase === 'confirm' || run.phase === 'deferred'
  const programFound = !custom && view?.live.detected === true

  const select = (id: string): void => {
    generation.current++
    setSelectedId(id)
    setPicked(id === '' ? NEW_AGENT_SEED : available.find(info => info.id === id))
    setDraft(undefined)
    setEditMode(false)
    setLoginRequested(false)
    commit({ phase: 'idle', steps: [] })
  }

  const save = async (state: Run, token: number, mode: AgentSaveMode): Promise<void> => {
    // A second click while the first save is still in flight must not queue a
    // second write of the same definition.
    const current = viewRef.current
    if (current === null || isBusy(state)) return
    const next = withStep(state, 'save', 'running')
    commit(next)
    try {
      const result = await acp.saveAgent(buildPayload(current.form, current.live, custom), mode)
      if (!alive(token)) return
      if (result.cancelled === true) {
        commit({
          ...withStep(next, 'save', 'failed'),
          phase: 'failed',
          saveError: acp.label('该 Agent 已被删除，本次保存已取消。', 'This agent was deleted, so this save was cancelled.'),
        })
        return
      }
      if (result.confirmationRequired) {
        // The host owns the gate. Its snapshot answers the two things the
        // refusal leaves open: which sessions are affected, and whether queueing
        // behind the turns exists on this host at all.
        let canDefer = false
        let active = result.activeSessions ?? []
        try {
          const gate = await acp.readSaveGate()
          if (!alive(token)) return
          canDefer = saveGateIsAvailable(gate)
          if (active.length === 0) active = gate.activeSessions.filter(entry => entry.agentId === agentId)
        } catch {
          canDefer = false
        }
        if (active.length === 0) {
          active = acp.getSnapshot().sessions
            .filter(session => session.agentId === agentId && session.released !== true && (session.running || session.settled === true))
            .map(session => ({ sessionId: session.sessionId, agentId: session.agentId }))
        }
        commit({ ...withStep(next, 'save', 'pending'), phase: 'confirm', confirm: active, canDefer })
        return
      }
      if (result.deferred) {
        commit({
          ...withStep(next, 'save', 'pending', acp.label('已暂存，回合结束后自动保存。', 'Held; it will be saved when the turns end.')),
          phase: 'deferred',
        })
        return
      }
      commit({ ...withStep(next, 'save', 'done'), phase: 'installed' })
      // Saved is the end of adding. The done card says what was saved and
      // offers the login — it never pushes one, because the user may already
      // be signed in from their own terminal.
      setStep(3)
      setStage('done')
    } catch (error) {
      if (!alive(token)) return
      commit({
        ...withStep(next, 'save', 'failed'),
        phase: 'failed',
        saveError: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const start = async (): Promise<void> => {
    if (view === null || runRef.current.phase === 'running' || isBusy(runRef.current)) return
    const token = ++generation.current
    const info = view.live
    const install = status === 'missing'
    let next: Run = { phase: 'running', steps: planSteps(acp, custom, status) }
    if (custom) {
      await save(next, token, 'direct')
      return
    }
    next = withStep(next, 'install', install ? 'running' : 'done')
    commit(next)
    if (install) {
      // The line the user is looking at, echoed back so the host refuses to run
      // a different one (a definition edited between detect and click).
      const result = await acp.installAgent(info.id, info.install?.command)
      if (!alive(token)) return
      next = { ...next, install: result }
      if (!result.ok) {
        commit({ ...withStep(next, 'install', 'failed', acp.label('安装器没有成功', 'The installer did not succeed')), phase: 'failed' })
        return
      }
      next = withStep(next, 'install', 'done', acp.label('安装命令执行完了', 'The install command finished'))
      commit(next)
    }
    next = withStep(next, 'detect', 'running')
    commit(next)
    // Re-detect BEFORE declaring the outcome: "still not found" must describe
    // the roster the user is looking at, not flash while the read is in flight.
    await acp.detectAgents()
    if (!alive(token)) return
    if (install && acp.getSnapshot().detectedAgents.find(entry => entry.id === info.id)?.detected !== true) {
      commit({
        ...withStep(next, 'detect', 'warn', acp.label('PATH 里还找不到这个程序', 'The program is not on PATH yet')),
        phase: 'notfound',
      })
      return
    }
    next = withStep(next, 'detect', 'done')
    commit(next)
    await save(next, token, 'direct')
  }

  /** After "still not found": look again; continue into the save once the program shows up. */
  const redetect = async (): Promise<void> => {
    if (view === null || isBusy(runRef.current)) return
    const token = generation.current
    const current = withStep(runRef.current, 'detect', 'running')
    commit({ ...current, phase: 'running' })
    await acp.detectAgents()
    if (!alive(token)) return
    if (acp.getSnapshot().detectedAgents.find(entry => entry.id === view.live.id)?.detected !== true) {
      commit({ ...withStep(current, 'detect', 'warn', acp.label('PATH 里还是找不到这个程序', 'The program is still not on PATH')), phase: 'notfound' })
      return
    }
    const next = withStep(current, 'detect', 'done')
    commit(next)
    await save(next, token, 'direct')
  }

  const retry = (): void => {
    const current = runRef.current
    if (current.steps.find(step => step.key === 'save')?.status === 'failed') void save(current, generation.current, 'direct')
    else void start()
  }

  /** A held save is the user's to take back: cancel it and start the step over. */
  const cancelHeld = async (): Promise<void> => {
    const token = generation.current
    if (!await acp.cancelSaveGate(`agent-save:${agentId}`) || !alive(token)) return
    commit({ phase: 'idle', steps: runRef.current.steps.map(step => ({ key: step.key, label: step.label, status: 'pending' })) })
  }

  /** Step 1's 添加 for a program already on this machine: the chain (no install) with default settings, straight away. */
  const quickAdd = (): void => {
    setStep(2)
    void start()
  }

  /** The done card's 登录: the click is the gesture that probes (it can start the agent). */
  const openLogin = (): void => {
    setLoginRequested(true)
    void acp.loadAuthMethods(agentId)
  }

  const authState = ui.authStates[agentId]
  const previousAuth = useRef(authState)
  useEffect(() => {
    const flipped = previousAuth.current !== 'authenticated' && authState === 'authenticated'
    previousAuth.current = authState
    if (flipped && step === 3 && stage === 'login') setStage('done')
  }, [authState, step, stage])
  // The probe 登录 started has landed (whatever the newer read that owns the
  // snapshot answered): an agent that says "already signed in" never gets a
  // login form — the done card simply says so.
  const probing = ui.loadingAuthMethods[agentId] === true
  useEffect(() => {
    if (!loginRequested || probing) return
    setLoginRequested(false)
    setStage(authState === 'authenticated' ? 'done' : 'login')
  }, [loginRequested, probing, authState])

  const copy = async (text: string): Promise<void> => {
    const outcome = await copyTextToClipboard(text)
    setCopied(outcome === 'copied' ? 'copied' : 'denied')
    if (copyTimer.current !== undefined) clearTimeout(copyTimer.current)
    copyTimer.current = setTimeout(() => setCopied(undefined), 1500)
  }

  const stepLabels = [
    acp.label('选择智能体', 'Choose an agent'),
    acp.label('安装并连接', 'Install and connect'),
    acp.label('登录并完成', 'Log in and finish'),
  ]
  const stepStateText = (value: StepStatus): string => (value === 'done'
    ? acp.label('已完成', 'done')
    : value === 'running'
      ? acp.label('进行中', 'in progress')
      : value === 'failed'
        ? acp.label('失败', 'failed')
        : value === 'warn'
          ? acp.label('需要处理', 'needs attention')
          : acp.label('等待中', 'waiting'))
  const steps = run.phase === 'idle' ? planSteps(acp, custom, status) : run.steps
  const saveFailed = run.steps.find(step => step.key === 'save')?.status === 'failed'
  const runningStep = run.steps.find(step => step.status === 'running')
  // The callouts below are `role="alert"`, so only the phases without one speak here.
  const statusText = run.phase === 'running' && runningStep !== undefined
    ? `${runningStep.label}…`
    : run.phase === 'installed'
      ? acp.label(`已添加 ${name}。`, `${name} added.`)
      : run.phase === 'failed'
        ? acp.label('没有成功，原因见上。', 'It did not succeed; see the reason above.')
        : ''
  const planTitle = custom
    ? acp.label('新建自定义 Agent', 'New Custom Agent')
    : editMode
      ? acp.label(`编辑 ${name}`, `Edit ${name}`)
      : status === 'missing'
        ? acp.label(`安装并添加 ${name}`, `Install and add ${name}`)
        : status === 'manual'
          ? acp.label(`${name} 的安装方式`, `How to install ${name}`)
          : acp.label(`添加 ${name}`, `Add ${name}`)
  const primaryLabel = custom || editMode
    ? acp.label('保存并启用', 'Save & Enable')
    : needsInstall
      ? acp.label('安装并添加', 'Install & add')
      : acp.label('添加', 'Add')
  const idleHint = custom || editMode
    ? acp.label('点下方的按钮保存配置。', 'Press the button below to save the settings.')
    : needsInstall
      ? acp.label('点下方的按钮开始；安装命令只在你确认后运行。', 'Starts when you press the button below; the install command runs only after you confirm.')
      : acp.label('点下方的按钮开始。', 'Starts when you press the button below.')

  return (
    <div className="dwa-wiz" ref={root}>
      <ol className="dwa-wiz-stepper" aria-label={acp.label('添加步骤', 'Add steps')}>
        {stepLabels.map((label, index) => {
          const n = index + 1
          return (
            <li key={label} className={n < step ? 'is-done' : n === step ? 'is-current' : ''} {...(n === step ? { 'aria-current': 'step' as const } : {})}>
              <span className="dwa-wiz-step-num" aria-hidden>{n < step ? '✓' : n}</span>
              <span>{label}{n < step && <span className="dwa-sr-only">（{acp.label('已完成', 'done')}）</span>}</span>
            </li>
          )
        })}
      </ol>

      {step === 1 && (
        <>
          <AddPicker acp={acp} agents={available} selectedId={selectedId} onSelect={select} />
          <div className="dwa-wiz-foot">
            <span className="dwa-wiz-foot-hint">
              {selectedId === null
                ? acp.label('请选择一个智能体', 'Pick an agent')
                : acp.label(`已选：${selectedId === '' ? acp.label('自定义', 'Custom') : name}`, `Selected: ${selectedId === '' ? acp.label('自定义', 'Custom') : name}`)}
            </span>
            {/* A program already on this machine has nothing to install, so it
                gets no 下一步: 添加 runs the chain with default settings, 编辑
                opens the same step to change the connection settings.
                Everything else still needs step 2 to show what it will run. */}
            {status === 'installed' ? (
              <>
                <button type="button" className="dwa-btn" onClick={() => { setEditMode(true); setStep(2) }}>
                  {acp.label('编辑', 'Edit')}
                </button>
                <button type="button" className="dwa-btn dwa-btn-primary" onClick={quickAdd}>
                  {acp.label('添加', 'Add')}
                </button>
              </>
            ) : selectedId !== null && (
              <button type="button" className="dwa-btn dwa-btn-primary" onClick={() => setStep(2)}>
                {acp.label('下一步', 'Next')}
              </button>
            )}
          </div>
        </>
      )}

      {step === 2 && view !== null && (
        <>
          <div className="dwa-wiz-grid">
            <div className="dwa-card dwa-wiz-card">
              <h4 className="dwa-row-title" ref={heading} tabIndex={-1}>{planTitle}</h4>
              {custom && !frozen && (
                <ConnectionFields
                  acp={acp}
                  form={view.form}
                  patch={patch}
                  custom
                  idValid={idValid}
                  idTaken={idTaken}
                  idDeleted={idDeleted}
                  cwdInvalid={cwdInvalid}
                  namePlaceholder={customName}
                  disabled={running}
                />
              )}
              {custom && frozen && (
                <div className={`dwa-wiz-callout${saved ? ' is-success' : ''}`}>
                  {saved
                    ? <><strong>{acp.label('配置已保存。', 'Settings saved.')}</strong>{acp.label('要修改它，回到智能体列表点「管理」。', 'To change it, use “Manage” in the agent list.')}</>
                    : acp.label('配置还没有写入，请按进度卡片里的提示处理。', 'The settings are not written yet; use the prompt in the progress card.')}
                </div>
              )}
              {status === 'missing' && !chainPassed && (
                <>
                  <ul className="dwa-wiz-facts">
                    <li>{view.live.install?.kind === 'steps'
                      ? acp.label('按顺序运行下面的命令', 'Runs the commands below in order')
                      : view.live.install?.kind === 'npm'
                        ? acp.label('通过 npm 全局安装这个智能体的命令行程序', 'Installs this agent’s command-line program globally through npm')
                        : acp.label('运行厂商的官方安装脚本，下载并安装它的命令行程序', 'Runs the vendor’s official install script to download and install its command-line program')}</li>
                    <li>{acp.label('需要联网，可能要一两分钟', 'Needs network access; may take a minute or two')}</li>
                    <li>{acp.label('只在这台电脑上安装程序，不会改动 DSH 的其它设置', 'Installs a program on this machine only; no other DSH setting changes')}</li>
                  </ul>
                  <div className="dwa-hint">{acp.label(
                    view.live.install?.kind === 'steps' ? '将在你的电脑上依次运行这些命令：' : '将在你的电脑上运行这条命令：',
                    view.live.install?.kind === 'steps' ? 'These commands will run on your machine:' : 'This command will run on your machine:',
                  )}</div>
                  <CommandBlock acp={acp} command={installCommand} copied={copied} onCopy={() => { void copy(installCommand) }} />
                </>
              )}
              {status === 'installed' && (
                <div className="dwa-wiz-callout is-success">
                  <strong>{acp.label('已在这台电脑上找到它。', 'Found on this machine.')}</strong>{acp.label('不需要安装。', 'No install needed.')}
                </div>
              )}
              {status === 'manual' && (
                <div className="dwa-wiz-callout is-warn">
                  <strong>{acp.label('还没有在这台电脑上找到它的程序，也没有经过核验的一键安装命令。', 'Its program is not on this machine, and there is no verified one-click install command for it.')}</strong>
                  {acp.label('请按它的官方文档自行安装；装好之后重新检测。', 'Install it per its official docs, then check again.')}
                  <div className="dwa-wiz-callout-actions">
                    <button type="button" className="dwa-btn" disabled={ui.detecting || running} onClick={() => { void acp.detectAgents() }}>
                      {ui.detecting ? acp.label('检测中…', 'Checking…') : acp.label('重新检测', 'Check again')}
                    </button>
                  </div>
                </div>
              )}
              {/* The connection form is always here, never behind a toggle: a
                  disclosure that swapped a read-only command line for the form
                  made one step read as two unrelated pages. The fields go away
                  once the write has left this card — held, awaiting
                  confirmation or saved: an edit there would never be written,
                  and the roster row's「管理」is where a saved agent is
                  changed. */}
              {!custom && !frozen && (
                <div className="dwa-wiz-conn">
                  <h4 className="dwa-section-title dwa-subsection-title">{acp.label('连接设置', 'Connection settings')}</h4>
                  <ConnectionFields
                    acp={acp}
                    form={view.form}
                    patch={patch}
                    custom={false}
                    idValid={idValid}
                    idTaken={idTaken}
                    idDeleted={idDeleted}
                    cwdInvalid={cwdInvalid}
                    namePlaceholder={view.live.name}
                    disabled={running}
                  />
                  <p className="dwa-hint">{acp.label('环境变量、MCP 服务器、空闲释放等更多选项，在智能体列表的「管理 → 高级」里。', 'Environment variables, MCP servers, idle release and more live under “Manage → Advanced” in the agent list.')}</p>
                </div>
              )}
              {!custom && !frozen && incomplete && (
                <p className="dwa-error" role="alert">{acp.label('请先补全启动命令、修正图标链接或工作目录。', 'Complete the launch command, fix the icon link or workspace path first.')}</p>
              )}
            </div>

            <div className="dwa-card dwa-wiz-card">
              <h4 className="dwa-row-title">{run.phase === 'idle' ? acp.label('接下来会发生什么', 'What happens next') : acp.label('进度', 'Progress')}</h4>
              <ol className="dwa-wiz-steps" aria-label={acp.label('进度', 'Progress')}>
                {steps.map(item => (
                  <li key={item.key} className={`is-${item.status}`}>
                    <span className="dwa-wiz-step-ico" aria-hidden>{STEP_ICON[item.status]}</span>
                    <span>
                      {item.label}
                      <span className="dwa-sr-only">（{stepStateText(item.status)}）</span>
                      {item.note !== undefined && <span className="dwa-wiz-step-note">{item.note}</span>}
                    </span>
                  </li>
                ))}
              </ol>
              {run.phase === 'idle' && <p className="dwa-hint">{idleHint}</p>}
              {run.phase === 'failed' && (
                <div className="dwa-wiz-callout is-danger" role="alert">
                  <strong>{saveFailed ? acp.label('配置没有保存。', 'The settings were not saved.') : acp.label('安装没有成功。', 'The installer did not succeed.')}</strong>
                  {saveFailed ? run.saveError : run.install?.error}
                  <div className="dwa-wiz-callout-actions">
                    <button type="button" className="dwa-btn" onClick={retry}>{saveFailed ? acp.label('重试保存', 'Retry save') : acp.label('重试', 'Retry')}</button>
                    {!saveFailed && (
                      <button type="button" className="dwa-btn dwa-btn-quiet" onClick={() => { void copy(installCommand) }}>
                        {copied === 'copied' ? acp.label('已复制', 'Copied') : acp.label('复制命令，手动安装', 'Copy the command and install it yourself')}
                      </button>
                    )}
                  </div>
                  {!saveFailed && copied === 'denied' && (
                    <div className="dwa-error">{acp.label('复制失败：浏览器拒绝了剪贴板访问。', 'Copy failed: the browser denied clipboard access.')}</div>
                  )}
                </div>
              )}
              {run.phase === 'notfound' && (
                <div className="dwa-wiz-callout is-warn" role="alert">
                  <strong>{acp.label('安装完成了，但还没找到这个程序。', 'Installed, but the program is still not found.')}</strong>
                  {acp.label('可能是安装目录还没进 PATH，重启 DSH 后再试；也可以先添加，稍后再处理。', 'Its install folder may not be on PATH yet — restart DSH and try again, or add it now and sort this out later.')}
                  <div className="dwa-wiz-callout-actions">
                    <button type="button" className="dwa-btn" onClick={() => { void redetect() }}>{acp.label('重新检测', 'Check again')}</button>
                    <button type="button" className="dwa-btn dwa-btn-primary" onClick={() => { void save(runRef.current, generation.current, 'direct') }}>
                      {acp.label('仍然添加', 'Add anyway')}
                    </button>
                  </div>
                </div>
              )}
              {run.phase === 'confirm' && (
                <div className="dwa-wiz-callout is-warn" role="alertdialog" aria-label={acp.label('保存确认', 'Save confirmation')}>
                  <div>{acp.label(`有 ${String(run.confirm?.length ?? 0)} 个会话正在运行。现在保存会中断这些会话。`, `${String(run.confirm?.length ?? 0)} session(s) are running. Saving now interrupts them.`)}</div>
                  {run.confirm !== undefined && run.confirm.length > 0 && (
                    <div className="dwa-hint dwa-mono dwa-wiz-sessions">
                      {run.confirm.slice(0, 6).map(entry => entry.dshSessionId ?? entry.sessionId).join('、')}
                      {run.confirm.length > 6 ? '…' : ''}
                    </div>
                  )}
                  <div className="dwa-wiz-callout-actions">
                    <button type="button" className="dwa-btn dwa-btn-quiet" disabled={running} onClick={() => commit({ ...runRef.current, phase: 'idle' })}>{acp.label('取消', 'Cancel')}</button>
                    {run.canDefer === true && (
                      <button type="button" className="dwa-btn" disabled={running} onClick={() => { void save(runRef.current, generation.current, 'defer') }}>{acp.label('回合结束后保存', 'Save after turns')}</button>
                    )}
                    <button type="button" className="dwa-btn dwa-btn-danger" disabled={running} onClick={() => { void save(runRef.current, generation.current, 'force') }}>{acp.label('立即保存（中断该 Agent）', 'Save now (interrupt this agent)')}</button>
                  </div>
                </div>
              )}
              {run.phase === 'deferred' && (
                <div className="dwa-wiz-callout" role="status">
                  {acp.label('配置已暂存，回合结束后自动保存；保存完成后才能登录。', 'The settings are held and will be saved when the turns end; logging in waits for that.')}
                  <div className="dwa-wiz-callout-actions">
                    <button type="button" className="dwa-btn" onClick={() => { void cancelHeld() }}>{acp.label('取消暂存', 'Cancel the held save')}</button>
                  </div>
                </div>
              )}
              {run.install !== undefined && run.install.log.length > 0 && (
                <details className="dwa-wiz-log">
                  <summary>{acp.label(`查看安装输出（${String(run.install.log.length)} 行）`, `View install output (${String(run.install.log.length)} lines)`)}</summary>
                  <pre>{run.install.log.join('\n')}</pre>
                </details>
              )}
              <div className="dwa-hint" role="status">{statusText}</div>
            </div>
          </div>

          <div className="dwa-wiz-foot">
            <button type="button" className="dwa-btn dwa-btn-quiet" disabled={running || frozen} onClick={() => { setEditMode(false); setStep(1) }}>{acp.label('上一步', 'Back')}</button>
            {run.phase === 'idle' && (
              <button type="button" className="dwa-btn dwa-btn-primary" disabled={incomplete} onClick={() => { void start() }}>{primaryLabel}</button>
            )}
            {run.phase === 'running' && (
              <button type="button" className="dwa-btn dwa-btn-primary" disabled aria-busy>
                {runningStep?.key === 'save'
                  ? acp.label('正在保存…', 'Saving…')
                  : runningStep?.key === 'detect'
                    ? acp.label('正在检测…', 'Checking…')
                    : acp.label('正在安装…', 'Installing…')}
              </button>
            )}
            {/* A saved agent never waits on this step: the save itself moves
                on to the done card. */}
          </div>
        </>
      )}

      {step === 3 && view !== null && stage === 'login' && (
        <>
          <div className="dwa-wiz-single">
            {programFound
              ? <div className="dwa-wiz-callout is-success"><strong>{acp.label('已添加到智能体列表。', 'Added to the agent list.')}</strong></div>
              : <div className="dwa-wiz-callout is-warn">{acp.label('程序还不在 PATH 里，已经先添加；第一次启动会失败。', 'The program is not on PATH yet, so it was added anyway; the first start will fail.')}</div>}
            <div className="dwa-card dwa-wiz-card">
              <h4 className="dwa-row-title" ref={heading} tabIndex={-1}>{acp.label(`登录 ${name}`, `Log in to ${name}`)}</h4>
              <p className="dwa-hint">{acp.label('登录之后就能在对话里使用它。', 'Log in to use it in conversations.')}</p>
              {ui.loadingAuthMethods[agentId] === true && <div className="dwa-hint" role="status">{readingLoginMethodsLabel(acp)}</div>}
              <LoginMethods acp={acp} agentId={agentId} agentName={name} variant="strip" />
            </div>
          </div>
          <div className="dwa-wiz-foot">
            <span className="dwa-wiz-foot-hint">
              {authState === 'authenticated' ? acp.label('已经登录。', 'Already logged in.') : acp.label('可以稍后再登录。', 'You can log in later.')}
            </span>
            <button
              type="button"
              className={authState === 'authenticated' ? 'dwa-btn dwa-btn-primary' : 'dwa-btn dwa-btn-quiet'}
              onClick={() => setStage('done')}
            >
              {authState === 'authenticated' ? acp.label('完成', 'Done') : acp.label('稍后登录', 'Log in later')}
            </button>
          </div>
        </>
      )}

      {step === 3 && view !== null && stage === 'done' && (
        <div className="dwa-wiz-single">
          <div className="dwa-card dwa-wiz-card">
            <h4 className="dwa-row-title" ref={heading} tabIndex={-1}>{acp.label(`${name} 已添加`, `${name} added`)}</h4>
            <ul className="dwa-wiz-checklist">
              {/* What the host can say about the PROGRAM, never more: found and
                  installed, found already, ran-but-not-found, or never installed. */}
              {!custom && (
                <li className={programFound ? '' : 'is-warn'}>
                  <span>{programFound ? '✓' : '!'}</span>
                  <span>{programFound
                    ? (run.install?.ok === true ? acp.label('程序已安装', 'Program installed') : acp.label('程序已就绪', 'Program ready'))
                    : run.install?.ok === true
                      ? acp.label('安装命令已执行，但还没找到程序', 'The install command ran, but the program was not found')
                      : acp.label('程序未安装：需按它的官方文档自行安装', 'Program not installed: install it per its official docs')}</span>
                </li>
              )}
              <li><span>✓</span><span>{acp.label('配置已保存', 'Settings saved')}</span></li>
              <li className={authState === 'authenticated' ? '' : 'is-todo'}>
                <span>{authState === 'authenticated' ? '✓' : '·'}</span>
                <span>{authState === 'authenticated'
                  ? acp.label('已登录', 'Logged in')
                  : authState === 'unauthenticated'
                    ? acp.label('还没登录', 'Not logged in yet')
                    : acp.label('登录状态未确认：之前在自己的终端里登录过就不用管', 'Login state unconfirmed: if you signed in from your own terminal before, there is nothing to do')}</span>
              </li>
            </ul>
            <div className="dwa-row-actions">
              <button type="button" className="dwa-btn dwa-btn-primary" onClick={onDone}>{acp.label('完成', 'Done')}</button>
              {/* Login is an offer, never a push: the user may have signed in
                  from their own terminal long before this plugin existed, and
                  this click is the only thing that may probe (and spawn). */}
              {authState !== 'authenticated' && (
                <button
                  type="button"
                  className="dwa-btn"
                  disabled={ui.loadingAuthMethods[agentId] === true}
                  onClick={openLogin}
                >
                  {ui.loadingAuthMethods[agentId] === true ? readingLoginMethodsLabel(acp) : acp.label('登录', 'Log in')}
                </button>
              )}
              <button type="button" className="dwa-btn" disabled={ui.defaultAgent === agentId} onClick={() => { void acp.setDefaultAgent(agentId) }}>
                {ui.defaultAgent === agentId ? acp.label('已是默认智能体', 'Already the default agent') : acp.label('设为默认智能体', 'Set as default agent')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
