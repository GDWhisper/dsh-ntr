// @vitest-environment jsdom
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildPermissionAsk } from '../src/bridge/permission-ask.ts'
import { PendingRequestLedger, permissionReplayFrames, permissionRequestFrame } from '../src/impl.ts'
import {
  configChoiceText,
  configOptionLabel,
  formatModelChoiceLabel,
  permissionOptionLabel,
  programKeyForAgent,
} from '../src/client/agent-label-text.ts'
import { AcpComposerMode, modeGlyphName } from '../src/client/composer-mode.tsx'
import { PermissionDock } from '../src/client/permission-dock.tsx'
import { PermissionMirrorCard } from '../src/client/panel/permission-mirror.tsx'
import { pendingPermissionFrom } from '../src/client/store/permission.ts'
import { pendingPatchFromResync } from '../src/client/store/stream-client.ts'
import { thoughtChip, thoughtSection } from '../src/client/thought-card.ts'
import { describeRoute, effortValue, menuFor, selectorView } from '../src/client/session-controls.tsx'
import type { AcpStore, PendingPermission, UiState } from '../src/client/store.ts'
import type { AcpAgentDef, AgentCatalogResult, AgentView } from '../src/protocol.ts'

afterEach(() => {
  cleanup()
})

const zh = { label: (zhText: string, _enText: string) => zhText }
const en = { label: (_zhText: string, enText: string) => enText }

function fakeStore(permissions: PendingPermission[], lang: 'zh' | 'en' = 'zh'): AcpStore {
  const snapshot = { permissions, elicitations: [] } as unknown as UiState
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => undefined,
    label: (zhText: string, enText: string) => (lang === 'zh' ? zhText : enText),
    respondPermission: vi.fn(async () => undefined),
  } as unknown as AcpStore
}

describe('agent-label-text', () => {
  it('resolves program keys from agent command and shares codebuddy / cbc tables', () => {
    const agents: Pick<AgentView, 'id' | 'command'>[] = [
      { id: 'my-cb', command: 'C:\\bin\\codebuddy.cmd' },
      { id: 'my-cbc', command: 'cbc' },
      { id: 'other', command: 'opencode' },
    ]
    expect(programKeyForAgent(agents, 'my-cb')).toBe('codebuddy')
    expect(programKeyForAgent(agents, 'my-cbc')).toBe('cbc')
    expect(programKeyForAgent(agents, 'missing')).toBe('')
    expect(programKeyForAgent(agents, undefined)).toBe('')

    expect(configOptionLabel(zh, 'codebuddy', 'mode', 'Permission Mode')).toBe('权限模式')
    expect(configOptionLabel(zh, 'cbc', 'mode', 'Permission Mode')).toBe('权限模式')
    expect(configOptionLabel(en, 'codebuddy', 'mode', 'Permission Mode')).toBe('Permission Mode')
    expect(configOptionLabel(zh, 'opencode', 'mode', 'Permission Mode')).toBe('Permission Mode')
  })

  it('disambiguates allow_always and allow by exact vendor name and guards against unknown keys', () => {
    // Persistent vs session-scoped `allow_always` share the same optionId in CodeBuddy.
    expect(permissionOptionLabel(zh, 'codebuddy', { optionId: 'allow_always', name: 'Always Allow' })).toBe('始终允许')
    expect(permissionOptionLabel(zh, 'codebuddy', { optionId: 'allow_always', name: 'Allow for this session' })).toBe('本次会话允许')
    expect(permissionOptionLabel(zh, 'codebuddy', { optionId: 'allow_always', name: 'Future scope' })).toBe('Future scope')

    expect(permissionOptionLabel(zh, 'codebuddy', { optionId: 'allow', name: 'Allow' })).toBe('允许')
    expect(permissionOptionLabel(zh, 'codebuddy', { optionId: 'allow', name: 'Allow once' })).toBe('允许一次')
    expect(permissionOptionLabel(zh, 'codebuddy', { optionId: 'allow', name: 'Allow something else' })).toBe('Allow something else')

    expect(permissionOptionLabel(zh, 'codebuddy', { optionId: 'reject', name: 'Reject' })).toBe('拒绝')
    expect(permissionOptionLabel(zh, 'codebuddy', { optionId: 'reject_and_exit_plan', name: 'Exit plan mode' })).toBe('退出计划模式')

    // Question asks keep agent wording verbatim even on CodeBuddy.
    expect(permissionOptionLabel(zh, 'codebuddy', { optionId: 'allow_always', name: 'Always Allow' }, 'question')).toBe('Always Allow')

    // Prototype keys and missing/unknown programs fall back verbatim.
    expect(permissionOptionLabel(zh, '__proto__', { optionId: 'reject', name: 'Reject' })).toBe('Reject')
    expect(permissionOptionLabel(zh, 'codebuddy', { optionId: 'constructor', name: 'Custom' })).toBe('Custom')
    expect(permissionOptionLabel(zh, undefined, { optionId: 'reject', name: 'Reject' })).toBe('Reject')
  })

  it('localizes mode, thought_level, sandbox, and outer config names with silent fallback', () => {
    expect(configChoiceText(zh, 'codebuddy', 'mode', {
      id: 'fullAccess',
      name: 'Full Access',
      description: 'Skips ALL permission checks including dangerous commands for all agents',
    })).toEqual({
      name: '完全访问',
      description: '跳过所有权限检查，包括所有 agent 的危险命令',
    })

    expect(configChoiceText(zh, 'codebuddy', 'thought_level', {
      id: 'max',
      name: 'Max',
      description: 'Maximum reasoning effort',
    })).toEqual({
      name: '最大',
      description: '最大推理强度',
    })

    expect(configChoiceText(zh, 'codebuddy', 'sandbox', {
      id: 'true',
      name: 'Sandbox Environment',
      description: 'Bash/PowerShell commands run inside the sandbox and require escalation to touch the host',
    })).toEqual({
      name: '沙箱环境',
      description: 'Bash/PowerShell 命令在沙箱中运行，访问宿主机需提权确认',
    })

    // Dynamic options (e.g. context_window, agent) translate only the outer name, not values.
    expect(configOptionLabel(zh, 'codebuddy', 'context_window', 'Context')).toBe('上下文')
    expect(configOptionLabel(zh, 'codebuddy', 'agent', 'Main Agent')).toBe('主 Agent')
    expect(configOptionLabel(zh, 'codebuddy', 'multitask', 'Multitask')).toBe('多任务')
    expect(configOptionLabel(zh, 'codebuddy', 'delegate', 'Delegate')).toBe('委派')
    expect(configChoiceText(zh, 'codebuddy', 'context_window', {
      id: '200000',
      name: '200K',
      description: '200K context budget',
    })).toEqual({ name: '200K', description: '200K context budget' })

    // Unknown choice id keeps agent text verbatim; empty description is omitted.
    expect(configChoiceText(zh, 'codebuddy', 'mode', { id: 'futureMode', name: 'Future Mode', description: 'New mode' }))
      .toEqual({ name: 'Future Mode', description: 'New mode' })
    expect(configChoiceText(zh, 'codebuddy', 'mode', { id: 'futureEmpty', name: 'Empty Mode', description: '' }))
      .toEqual({ name: 'Empty Mode' })
    expect(configChoiceText(zh, 'codebuddy', '__proto__', { id: 'toString', name: 'Fallback' }))
      .toEqual({ name: 'Fallback' })
  })

  it('shows pi thinking levels without the agent\'s "Thinking:" prefix', () => {
    expect(configChoiceText(zh, 'pi-acp', 'thought_level', { id: 'max', name: 'Thinking: max' }))
      .toEqual({ name: '最大' })
    expect(configChoiceText(en, 'pi', 'thought_level', { id: 'xhigh', name: 'Thinking: xhigh' }))
      .toEqual({ name: 'X-High' })
    expect(configChoiceText(zh, 'pi-acp', 'thought_level', { id: 'off', name: 'Thinking: off' }))
      .toEqual({ name: '关闭' })
  })

  it('propagates program through buildPermissionAsk, live/replay frames, and store projection', () => {
    const def = {
      id: 'renamed-cb',
      title: 'My CB',
      command: 'C:\\tools\\codebuddy.cmd',
      args: ['--acp'],
      env: {},
      allowedCwdRoots: ['/w'],
    } as AcpAgentDef
    const built = buildPermissionAsk({
      def,
      toolCall: { toolCallId: 'tc-1', title: 'Bash' },
      options: [
        { optionId: 'allow_always', name: 'Always Allow', kind: 'allow_always' },
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
      mode: 'wait',
      timeoutMs: 0,
      elicitationTimeoutMs: 60_000,
      questionTimeoutMode: 'cancel',
      dshSessionId: 'chat-cb',
      now: 1_000,
    })
    expect(built.view.program).toBe('codebuddy')
    const view = { requestId: 'req-1', sessionId: 'acp-1', ...built.view }
    const live = permissionRequestFrame(view) as Extract<ReturnType<typeof permissionRequestFrame>, { type: 'permission/request' }>
    const [replayed] = permissionReplayFrames([view])
    expect(live.program).toBe('codebuddy')
    expect(replayed).toEqual(live)
    expect(pendingPermissionFrom(live).program).toBe('codebuddy')

    // Verify `program` also survives PendingRequestLedger.pendingViews() -> pending/list resync patch.
    const ledger = new PendingRequestLedger()
    ledger.create('acp-1', () => undefined, built.view)
    const patch = pendingPatchFromResync({ permissions: ledger.pendingViews(), elicitations: [] }, true)
    expect('permissions' in patch && patch.permissions[0]?.program).toBe('codebuddy')
  })

  it('renders localized CodeBuddy labels in PermissionDock and PermissionMirrorCard, keeps questions verbatim, and supports en locale', () => {
    const permission: PendingPermission = {
      requestId: 'req-cb',
      sessionId: 'acp-cb',
      dshSessionId: 'chat-cb',
      program: 'codebuddy',
      toolName: 'Bash',
      options: [
        { optionId: 'allow_always', name: 'Allow for this session', kind: 'allow_always', warning: 'Session scope warning' },
        { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
      timeoutMode: 'wait',
    }
    const store = fakeStore([permission], 'zh')
    render(createElement(PermissionDock, { acp: store, sessionId: 'chat-cb' }))
    expect(screen.getByRole('button', { name: '本次会话允许' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '允许一次' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '拒绝' })).toBeTruthy()
    expect(screen.getByText('本次会话允许:')).toBeTruthy()
    cleanup()

    const enStore = fakeStore([permission], 'en')
    render(createElement(PermissionDock, { acp: enStore, sessionId: 'chat-cb' }))
    expect(screen.getByRole('button', { name: 'Allow for this session' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reject' })).toBeTruthy()
    cleanup()

    render(createElement(PermissionMirrorCard, { acp: store, ui: store.getSnapshot() }))
    expect(screen.getByRole('button', { name: '本次会话允许' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '允许一次' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '拒绝' })).toBeTruthy()
    expect(screen.getByText('本次会话允许:')).toBeTruthy()
    cleanup()

    // Question asks keep option names verbatim in both Dock and Mirror.
    const questionAsk: PendingPermission = {
      ...permission,
      requestId: 'req-q',
      askKind: 'question',
      options: [{ optionId: 'allow_always', name: 'Always Allow', kind: 'allow_always' }],
    }
    const qStore = fakeStore([questionAsk], 'zh')
    render(createElement(PermissionDock, { acp: qStore, sessionId: 'chat-cb' }))
    expect(screen.getByRole('button', { name: 'Always Allow' })).toBeTruthy()
    cleanup()
    render(createElement(PermissionMirrorCard, { acp: qStore, ui: qStore.getSnapshot() }))
    expect(screen.getByRole('button', { name: 'Always Allow' })).toBeTruthy()
  })

  it('localizes AcpComposerMode trigger, menu labels, and descriptions while omitting empty descriptions', () => {
    const snapshot = {
      agents: [{ id: 'my-cb', title: 'CB', command: 'codebuddy', args: ['--acp'], allowedCwdRoots: ['/w'], state: 'ready', liveSessions: [] }],
      detectedAgents: [],
      acpMode: { 'chat-mode': true },
      chatSessionsFor: 'chat-mode',
      chatSessions: [{
        sessionId: 'acp-mode',
        agentId: 'my-cb',
        modes: {
          currentModeId: 'default',
          availableModes: [
            { id: 'default', name: 'Always Ask', description: 'Prompts for permission on first use of each tool' },
            { id: 'fullAccess', name: 'Full Access', description: 'Skips ALL permission checks including dangerous commands for all agents' },
            { id: 'customEmpty', name: 'Custom Empty', description: '' },
          ],
        },
      }],
      chatLockedAgent: {},
      chatBoundAgent: {},
      chatChoice: {},
      seatCatalogs: {},
    } as unknown as UiState
    const acp = {
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
      label: (zhText: string, _enText: string) => zhText,
      loadChatSessions: vi.fn(async () => undefined),
      loadAgentCatalog: vi.fn(async () => undefined),
      setChatSessionMode: vi.fn(async () => undefined),
    } as unknown as AcpStore
    const useSession = ((sel: (s: { running: boolean }) => unknown) => sel({ running: false })) as unknown as Parameters<typeof AcpComposerMode>[0]['useSession']

    expect(modeGlyphName('default', 'Always Ask')).toBe('read-only')
    const { container } = render(createElement(AcpComposerMode, { acp, sessionId: 'chat-mode', useSession }))
    const trigger = screen.getByRole('button', { name: '智能体权限：每次询问' })
    expect(trigger.textContent).toContain('每次询问')
    fireEvent.click(trigger)

    expect(screen.getByText('首次使用每个工具时询问权限')).toBeTruthy()
    expect(screen.getByText('完全访问')).toBeTruthy()
    expect(screen.getByText('跳过所有权限检查，包括所有 agent 的危险命令')).toBeTruthy()
    expect(screen.getByText('Custom Empty')).toBeTruthy()
    // Empty description must not emit an empty detail span.
    const details = Array.from(container.ownerDocument.querySelectorAll('.ntr-nselect-option-detail'))
    expect(details.every(node => (node.textContent ?? '').length > 0)).toBe(true)
  })

  it('localizes thought chip/section, thoughtUnknown active level, effortValue, and advanced menu entries for CodeBuddy', () => {
    const route = {
      agentId: 'renamed-cb',
      agentTitle: 'CB',
      modelId: 'renamed-cb@deepseek-v4.1-flash',
      modelLabel: 'DeepSeek-V4.1-Flash',
      efforts: [{ id: 'max', name: 'Max', description: 'Maximum reasoning effort' }],
      effectiveEffort: 'max',
      effortLabel: 'Max',
    }
    expect(thoughtChip(route, zh, 'codebuddy').label).toBe('思考 · 最大')
    expect(effortValue(route, zh, 'codebuddy')).toBe('最大')
    expect(thoughtSection(route, zh, undefined, 'codebuddy').items[1]).toMatchObject({
      id: 'max',
      label: '最大',
      detail: '最大推理强度',
    })
    expect(thoughtSection({ ...route, thoughtUnknown: 'new-model' }, zh, undefined, 'codebuddy').items[1]).toMatchObject({
      id: 'max',
      label: '最大',
      active: true,
    })

    const agents: AgentView[] = [{
      id: 'renamed-cb',
      title: 'CB',
      command: 'codebuddy',
      args: ['--acp'],
      allowedCwdRoots: ['/w'],
      state: 'ready',
      liveSessions: [],
    }]
    const catalog = {
      agentId: 'renamed-cb',
      title: 'CB',
      extras: [
        {
          configId: 'sandbox',
          name: 'Sandbox',
          currentValue: 'true',
          choices: [{ id: 'true', name: 'Sandbox Environment', description: 'Bash/PowerShell commands run inside the sandbox and require escalation to touch the host' }],
        },
        {
          configId: 'multitask',
          name: 'Multitask',
          kind: 'boolean',
          currentValue: 'false',
          choices: [],
        },
      ],
    } as unknown as AgentCatalogResult

    const extras = [
      {
        configId: 'sandbox',
        name: 'Sandbox',
        value: 'true',
        choices: [{ id: 'true', name: 'Sandbox Environment', description: 'Bash/PowerShell commands run inside the sandbox and require escalation to touch the host' }],
      },
      { configId: 'multitask', name: 'Multitask', kind: 'boolean' as const, value: 'false', choices: [] },
    ]
    const view = selectorView({
      acp: zh as unknown as AcpStore,
      route,
      agents,
      agentListed: true,
      rosterLoaded: true,
      extras,
    })
    expect(view.caption).toBe('最大')
    expect(view.cells.find(cell => cell.kind === 'advanced')?.value).toBe('沙箱、多任务')

    const advanced = menuFor('advanced', {
      acp: zh as unknown as AcpStore,
      agents,
      missingPrograms: new Set(),
      route,
      catalog,
    })
    expect(advanced.sections[0]).toMatchObject({
      id: 'config:sandbox',
      title: '沙箱',
      items: [{
        id: 'true',
        label: '沙箱环境',
        detail: 'Bash/PowerShell 命令在沙箱中运行，访问宿主机需提权确认',
        active: true,
      }],
    })
    expect(advanced.sections[1]).toMatchObject({
      id: 'config:multitask',
      items: [{ id: 'true', label: '多任务', active: false, checkbox: true }],
    })
  })

  it('hides system and extracts trailing multiplier only for qoder-agent-acp model labels', () => {
    expect(formatModelChoiceLabel('qoder-agent-acp', 'Auto · system · 0.3×')).toEqual({
      label: 'Auto',
      trailing: '0.3×',
      inline: 'Auto · 0.3×',
    })
    expect(formatModelChoiceLabel('qoder-agent-acp', 'Ultimate · system · 2×')).toEqual({
      label: 'Ultimate',
      trailing: '2×',
      inline: 'Ultimate · 2×',
    })
    expect(formatModelChoiceLabel('qoder-agent-acp', 'MyModel · custom · 0×')).toEqual({
      label: 'MyModel · custom',
      trailing: '0×',
      inline: 'MyModel · custom · 0×',
    })
    expect(formatModelChoiceLabel('qoder-agent-acp', 'Auto · system')).toEqual({
      label: 'Auto',
      inline: 'Auto',
    })
    expect(formatModelChoiceLabel('qoder-agent-acp', 'Auto · 0.3×')).toEqual({
      label: 'Auto',
      trailing: '0.3×',
      inline: 'Auto · 0.3×',
    })
    expect(formatModelChoiceLabel('qoder-agent-acp', 'system · 0.3×')).toEqual({
      label: 'system',
      trailing: '0.3×',
      inline: 'system · 0.3×',
    })
    expect(formatModelChoiceLabel('qoder-agent-acp', 'Plain')).toEqual({
      label: 'Plain',
      inline: 'Plain',
    })
    expect(formatModelChoiceLabel('qoder-agent-acp', 'Foo · Bar · system · 0.3×')).toEqual({
      label: 'Foo · Bar',
      trailing: '0.3×',
      inline: 'Foo · Bar · 0.3×',
    })
    expect(formatModelChoiceLabel('qoder-agent-acp', '   · system · 0.3×')).toEqual({
      label: '   · system · 0.3×',
      inline: '   · system · 0.3×',
    })
    expect(formatModelChoiceLabel('qoder-agent-acp', 'Auto · 0.3x')).toEqual({
      label: 'Auto · 0.3x',
      inline: 'Auto · 0.3x',
    })
    expect(formatModelChoiceLabel('codebuddy', 'Auto · system · 0.3×')).toEqual({
      label: 'Auto · system · 0.3×',
      inline: 'Auto · system · 0.3×',
    })
    expect(formatModelChoiceLabel(undefined, 'Auto · system · 0.3×')).toEqual({
      label: 'Auto · system · 0.3×',
      inline: 'Auto · system · 0.3×',
    })

    const agents: AgentView[] = [{
      id: 'qoder',
      title: 'Qoder',
      command: 'C:\\bin\\qoder-agent-acp.cmd',
      args: [],
      allowedCwdRoots: [],
      state: 'ready',
      liveSessions: [],
    }]
    const catalog: AgentCatalogResult = {
      agentId: 'qoder',
      title: 'Qoder',
      base: { id: 'qoder', name: 'Qoder' },
      variants: [
        { id: 'qoder@auto', name: 'Auto · system · 0.3×' },
        { id: 'qoder@ultimate', name: 'Ultimate · system · 2×' },
      ],
      currentModel: { value: 'auto', name: 'Auto · system · 0.3×' },
    }
    const route = describeRoute(agents, undefined, 'qoder', catalog)
    expect(route.modelLabel).toBe('Auto · 0.3×')

    const modelMenu = menuFor('model', {
      acp: zh as unknown as AcpStore,
      agents,
      route,
      catalog,
    })
    expect(modelMenu.sections[0]?.items.slice(0, 2)).toEqual([
      { id: 'qoder@auto', label: 'Auto', trailing: '0.3×', active: true },
      { id: 'qoder@ultimate', label: 'Ultimate', trailing: '2×', active: false },
    ])

    const staleRoute = describeRoute(
      agents,
      undefined,
      'qoder',
      { ...catalog, variants: [] },
      'qoder',
      { agentId: 'qoder', modelId: 'qoder@auto' },
    )
    const staleMenu = menuFor('model', {
      acp: zh as unknown as AcpStore,
      agents,
      route: staleRoute,
      catalog: { ...catalog, variants: [] },
    })
    expect(staleMenu.sections[0]?.items[0]).toMatchObject({
      id: 'qoder@auto',
      label: 'Auto · 当前',
      trailing: '0.3×',
      active: true,
    })
  })
})
