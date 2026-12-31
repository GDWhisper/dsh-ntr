/**
 * Personal assistant role-based project-lead roster settings mounted inside
 * `AssistantSettingsTab`.
 *
 * Each role assigns a `primary` project lead and an optional `backup` lead.
 * ACP agents and DSH native sessions are equal citizens in both slots. The
 * roster is fully independent of `acp_delegate`, with a one-shot import button
 * for convenience.
 */
import { useEffect, useRef, useState } from 'react'
import { DELEGATE_DESCRIPTION_MAX } from '../protocol.ts'
import type { AssistantSettings, AssistantSettingsPatch } from '../protocol/assistant.ts'
import {
  ASSISTANT_DISPATCH_ROLE_NAME_MAX,
  ASSISTANT_DISPATCH_ROLES_MAX,
  isAssistantDispatchRoleEnabled,
  slugifyAssistantRoleId,
  type AssistantDispatchAssignee,
  type AssistantDispatchRole,
} from '../protocol/assistant-dispatch.ts'
import { buildRolesFromDelegate } from '../impl/assistant-dispatch.ts'
import { AssistantTooltip } from './assistant-primitives.tsx'
import { AssigneeSlotEditor, defaultAcpAssignee } from './assistant-dispatch-assignee.tsx'
import { resolvePresetDisplay } from './panel/advisor-presets-row.tsx'
import { PillSwitch } from './skills-mcp-preference.tsx'
import type { AcpStore, UiState } from './store.ts'

const WARN_FG = 'var(--dsw-alias-state-warn-primary, #b45309)'
const BADGE_FG = 'var(--dsw-alias-state-business-primary, #2563eb)'

export interface AssistantDispatchSettingsProps {
  acp: AcpStore
  ui: UiState
  settings: AssistantSettings
  saving: boolean
  patch: (next: AssistantSettingsPatch) => Promise<boolean>
}

function summarizeAssignee(
  assignee: AssistantDispatchAssignee,
  ui: UiState,
  acp: AcpStore,
): string {
  if (assignee.channel === 'acp') {
    const agent = ui.agents.find(item => item.id === assignee.agentId)
    const name = agent === undefined ? `${assignee.agentId}${acp.label('（已删除）', ' (deleted)')}` : agent.title
    const extras: string[] = []
    if (assignee.model !== undefined) extras.push(assignee.model)
    if (assignee.effort !== undefined) extras.push(assignee.effort)
    if (assignee.mode !== undefined) extras.push(assignee.mode)
    return extras.length === 0 ? `ACP · ${name}` : `ACP · ${name} (${extras.join(' / ')})`
  }
  const preset = assignee.agentPreset ?? 'standard'
  const presetRow = (ui.advisorPresets ?? []).find(item => item.id === preset)
  const presetLabel = presetRow === undefined ? preset : resolvePresetDisplay(presetRow, acp.label).name
  const extras = [presetLabel]
  if (assignee.model !== undefined) extras.push(assignee.model.model)
  if (assignee.effort !== undefined) extras.push(assignee.effort)
  return `${acp.label('原生', 'Native')} · ${extras.join(' / ')}`
}

export function AssistantDispatchSettings({
  acp,
  ui,
  settings,
  saving,
  patch,
}: AssistantDispatchSettingsProps) {
  const roles = settings.dispatch?.roles ?? []
  const defaultRoleId = settings.dispatch?.defaultRoleId ?? ''
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [importNote, setImportNote] = useState<string | undefined>()
  const rootRef = useRef<HTMLDivElement>(null)
  const requestedCatalogsRef = useRef<Set<string>>(new Set())
  // Keep latest roles/defaultRoleId refs so rapid blur + click edits in the same
  // tick compose against each other instead of overwriting with stale props.
  const latestRolesRef = useRef<AssistantDispatchRole[]>(roles)
  const latestDefaultRef = useRef<string>(defaultRoleId)
  const inFlightRef = useRef(0)

  useEffect(() => {
    if (inFlightRef.current === 0) {
      latestRolesRef.current = roles
      latestDefaultRef.current = defaultRoleId
    }
  }, [roles, defaultRoleId])

  const enabledRoles = roles.filter(isAssistantDispatchRoleEnabled)
  const defaultRole = defaultRoleId === '' ? undefined : roles.find(role => role.id === defaultRoleId)
  const defaultMissing = defaultRoleId !== '' && defaultRole === undefined
  const defaultDisabled = defaultRole !== undefined && !isAssistantDispatchRoleEnabled(defaultRole)

  // Omit dependency array so visibility flips (parent removing `[hidden]`) re-check;
  // `requestedCatalogsRef` prevents duplicate requests per agent.
  useEffect(() => {
    if (typeof acp.loadCachedModels !== 'function') return
    if (rootRef.current?.closest('[hidden]') !== null) return
    for (const agent of ui.agents) {
      if (ui.modelCatalogs?.[agent.id] !== undefined) continue
      if (requestedCatalogsRef.current.has(agent.id)) continue
      requestedCatalogsRef.current.add(agent.id)
      void acp.loadCachedModels(agent.id)
    }
  })

  const commitRoles = async (
    nextRoles: AssistantDispatchRole[],
    nextDefaultRoleId?: string | null,
  ): Promise<boolean> => {
    const prevRoles = latestRolesRef.current
    const prevDefault = latestDefaultRef.current
    latestRolesRef.current = nextRoles
    if (nextDefaultRoleId !== undefined) latestDefaultRef.current = nextDefaultRoleId ?? ''
    inFlightRef.current++
    try {
      const ok = await patch({
        dispatch: {
          roles: nextRoles,
          ...(nextDefaultRoleId === undefined ? {} : { defaultRoleId: nextDefaultRoleId }),
        },
      })
      if (!ok) {
        latestRolesRef.current = prevRoles
        latestDefaultRef.current = prevDefault
      }
      return ok
    } finally {
      inFlightRef.current = Math.max(0, inFlightRef.current - 1)
    }
  }

  const updateRole = (roleId: string, updater: (role: AssistantDispatchRole) => AssistantDispatchRole): void => {
    const currentRoles = latestRolesRef.current
    if (!currentRoles.some(role => role.id === roleId)) return
    const nextRoles = currentRoles.map(role => (role.id === roleId ? updater(role) : role))
    void commitRoles(nextRoles)
  }

  const removeRole = async (roleId: string): Promise<void> => {
    const currentRoles = latestRolesRef.current
    const nextRoles = currentRoles.filter(role => role.id !== roleId)
    const clearDefault = latestDefaultRef.current === roleId ? null : undefined
    const ok = await commitRoles(nextRoles, clearDefault)
    if (!ok) return
    setExpanded(prev => {
      const next = new Set(prev)
      next.delete(roleId)
      return next
    })
  }

  const addRole = async (): Promise<void> => {
    const currentRoles = latestRolesRef.current
    if (currentRoles.length >= ASSISTANT_DISPATCH_ROLES_MAX) return
    const existingIds = new Set(currentRoles.map(role => role.id))
    const id = slugifyAssistantRoleId('role', existingIds)
    const primary: AssistantDispatchAssignee = defaultAcpAssignee(ui) ?? { channel: 'native', agentPreset: 'standard' }
    const role: AssistantDispatchRole = {
      id,
      name: acp.label('新角色', 'New role'),
      primary,
    }
    setImportNote(undefined)
    const ok = await commitRoles([...currentRoles, role])
    if (!ok) return
    setExpanded(prev => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  const importFromDelegate = async (): Promise<void> => {
    const views = ui.agents.map(agent => ({ id: agent.id, title: agent.title }))
    const { roles: nextRoles, importedCount } = buildRolesFromDelegate(views, ui.delegate, latestRolesRef.current)
    if (importedCount === 0) {
      setImportNote(acp.label('无新增可导入智能体', 'Nothing new to import'))
      return
    }
    const ok = await commitRoles(nextRoles)
    if (!ok) return
    setImportNote(acp.label(`已导入 ${String(importedCount)} 个角色`, `Imported ${String(importedCount)} role(s)`))
  }

  const canAddRole = roles.length < ASSISTANT_DISPATCH_ROLES_MAX

  return (
    <div ref={rootRef}>
      <div className="ntr-asst-group-head" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <h4 className="dwa-group-label" style={{ margin: 0 }}>
          {acp.label('项目负责人角色清单', 'Project-lead role roster')}
        </h4>
        <AssistantTooltip
          side="top"
          label={acp.label(
            'ACP 与 DSH 原生同级；优先级：显式指定 > 角色主力（启动失败或不可用时切替补）> 宿主/进程默认。显式点名清单外的可用目标同样放行。本清单与子智能体委派独立，立即生效。',
            'ACP and DSH native are equal citizens. Precedence: explicit request > role primary (auto-fallback to backup before start) > host/process default. Direct targets outside the roster are allowed. Independent of subagent delegation; applies immediately.',
          )}
        >
          <button
            type="button"
            className="dwa-info-btn"
            style={{ marginTop: 0 }}
            aria-label={acp.label('派发规则说明', 'Dispatch rules')}
          >
            i
          </button>
        </AssistantTooltip>
      </div>

      <div className="dwa-preferences">
        <div className="dwa-preference-row">
          <div className="dwa-preference-label">{acp.label('默认派发角色', 'Default dispatch role')}</div>
          <select
            className="dwa-select"
            aria-label={acp.label('默认派发角色', 'Default dispatch role')}
            disabled={saving}
            value={defaultRoleId}
            onChange={event => {
              const value = event.target.value
              latestDefaultRef.current = value
              void patch({ dispatch: { defaultRoleId: value === '' ? null : value } })
            }}
          >
            <option value="">{acp.label('不设默认（按任务选择）', 'No default')}</option>
            {defaultMissing && (
              <option value={defaultRoleId}>
                {acp.label(`${defaultRoleId}（已删除）`, `${defaultRoleId} (deleted)`)}
              </option>
            )}
            {defaultDisabled && defaultRole !== undefined && (
              <option value={defaultRoleId}>
                {acp.label(`${defaultRole.name} (${defaultRoleId})（已关闭）`, `${defaultRole.name} (${defaultRoleId}) (disabled)`)}
              </option>
            )}
            {enabledRoles.map(role => (
              <option key={role.id} value={role.id}>
                {role.name} ({role.id})
              </option>
            ))}
          </select>
        </div>

        {(defaultMissing || defaultDisabled) && (
          <div className="dwa-preference-note">
            <div className="dwa-preference-copy" style={{ color: WARN_FG, marginTop: 0 }}>
              {defaultMissing
                ? acp.label('默认角色已删除', 'Default role was deleted')
                : acp.label('默认角色已关闭', 'Default role is disabled')}
            </div>
          </div>
        )}

        <div className="dwa-preference-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div className="dwa-preference-copy" style={{ margin: 0, flex: '1 1 160px' }}>
            {roles.length === 0
              ? acp.label('暂无角色', 'No roles')
              : acp.label(
                  `${String(roles.length)} 个角色 · ${String(enabledRoles.length)} 启用`,
                  `${String(roles.length)} role(s) · ${String(enabledRoles.length)} enabled`,
                )}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <AssistantTooltip
              side="top"
              label={acp.label(
                '一次性拷贝委派名册中的可用 ACP 智能体（跳过已存在的主力），之后互不联动。',
                'One-shot copy of enabled ACP agents from delegation (skips existing primaries); unlinked afterwards.',
              )}
            >
              <button
                type="button"
                className="dwa-btn dwa-btn-secondary"
                disabled={saving || !canAddRole}
                onClick={() => { void importFromDelegate() }}
              >
                {acp.label('从委派名册导入', 'Import from delegation')}
              </button>
            </AssistantTooltip>
            <button
              type="button"
              className="dwa-btn dwa-btn-primary"
              disabled={saving || !canAddRole}
              onClick={() => { void addRole() }}
            >
              {acp.label('新增角色', 'Add role')}
            </button>
          </div>
        </div>

        {importNote !== undefined && (
          <div className="dwa-preference-note">
            <div className="dwa-preference-copy" style={{ marginTop: 0 }}>{importNote}</div>
          </div>
        )}

        {roles.map(role => {
          const enabled = isAssistantDispatchRoleEnabled(role)
          const isOpen = expanded.has(role.id)
          return (
            <AssistantDispatchRoleRow
              key={role.id}
              acp={acp}
              ui={ui}
              role={role}
              enabled={enabled}
              isDefault={defaultRoleId === role.id && enabled}
              expanded={isOpen}
              saving={saving}
              onToggleExpand={() => {
                setExpanded(prev => {
                  const next = new Set(prev)
                  if (next.has(role.id)) next.delete(role.id)
                  else next.add(role.id)
                  return next
                })
              }}
              onToggleEnabled={nextEnabled => {
                updateRole(role.id, current => {
                  const next: AssistantDispatchRole = { ...current }
                  if (nextEnabled) delete next.enabled
                  else next.enabled = false
                  return next
                })
              }}
              onUpdate={updater => {
                updateRole(role.id, updater)
              }}
              onDelete={() => { void removeRole(role.id) }}
            />
          )
        })}
      </div>
    </div>
  )
}

function AssistantDispatchRoleRow(props: {
  acp: AcpStore
  ui: UiState
  role: AssistantDispatchRole
  enabled: boolean
  isDefault: boolean
  expanded: boolean
  saving: boolean
  onToggleExpand: () => void
  onToggleEnabled: (enabled: boolean) => void
  onUpdate: (updater: (current: AssistantDispatchRole) => AssistantDispatchRole) => void
  onDelete: () => void
}) {
  const { acp, ui, role, enabled, isDefault, expanded, saving, onToggleExpand, onToggleEnabled, onUpdate, onDelete } = props
  const [nameDraft, setNameDraft] = useState(role.name)
  const [descDraft, setDescDraft] = useState(role.description ?? '')

  useEffect(() => { setNameDraft(role.name) }, [role.name])
  useEffect(() => { setDescDraft(role.description ?? '') }, [role.description])

  const commitName = (): void => {
    const trimmed = nameDraft.trim()
    if (trimmed === '') {
      setNameDraft(role.name)
      return
    }
    if (trimmed !== role.name) {
      onUpdate(current => ({ ...current, name: trimmed }))
    }
  }

  const commitDesc = (): void => {
    const trimmed = descDraft.trim()
    if (trimmed === (role.description ?? '')) return
    onUpdate(current => {
      const next: AssistantDispatchRole = { ...current }
      if (trimmed === '') delete next.description
      else next.description = trimmed
      return next
    })
  }

  const summaryParts = [`${acp.label('主力', 'Primary')}: ${summarizeAssignee(role.primary, ui, acp)}`]
  if (role.backup !== undefined) {
    summaryParts.push(`${acp.label('替补', 'Backup')}: ${summarizeAssignee(role.backup, ui, acp)}`)
  }

  return (
    <div
      className="dwa-preference-row"
      style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10, opacity: enabled ? 1 : 0.7 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <button
          type="button"
          onClick={onToggleExpand}
          aria-expanded={expanded}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            background: 'none',
            border: 'none',
            padding: 0,
            cursor: 'pointer',
            color: 'inherit',
            textAlign: 'left',
            flex: 1,
            minWidth: 0,
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span className="dwa-preference-label">{role.name}</span>
              <span className="dwa-preference-copy" style={{ margin: 0 }}>{role.id}</span>
              {isDefault && (
                <span style={{ fontSize: 12, color: BADGE_FG }}>
                  {acp.label('默认', 'default')}
                </span>
              )}
            </div>
            <div className="dwa-preference-copy" style={{ margin: 0 }}>
              {summaryParts.join(' · ')}
            </div>
          </div>
          <span aria-hidden="true" style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary, inherit)' }}>
            {expanded ? '▾' : '▸'}
          </span>
        </button>
        <PillSwitch
          checked={enabled}
          disabled={saving}
          label={acp.label(`启用角色 ${role.name}`, `Enable role ${role.name}`)}
          onChange={onToggleEnabled}
        />
      </div>

      {expanded && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
            <label className="dwa-field" style={{ flex: '1 1 200px' }}>
              <span className="dwa-field-label">{acp.label('角色名称', 'Role name')}</span>
              <input
                className="dwa-input"
                aria-label={acp.label(`角色名称 · ${role.id}`, `Role name · ${role.id}`)}
                maxLength={ASSISTANT_DISPATCH_ROLE_NAME_MAX}
                disabled={saving}
                value={nameDraft}
                onChange={event => setNameDraft(event.target.value)}
                onBlur={commitName}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    commitName()
                  }
                }}
              />
            </label>
            <button
              type="button"
              className="dwa-btn dwa-btn-secondary"
              disabled={saving}
              onClick={onDelete}
            >
              {acp.label('删除角色', 'Delete role')}
            </button>
          </div>

          <label className="dwa-field">
            <span className="dwa-field-label">{acp.label('职责描述', 'Description')}</span>
            <input
              className="dwa-input"
              aria-label={acp.label(`职责描述 · ${role.id}`, `Role description · ${role.id}`)}
              maxLength={DELEGATE_DESCRIPTION_MAX}
              disabled={saving}
              placeholder={acp.label('适合负责的任务类型', 'Best suited for')}
              value={descDraft}
              onChange={event => setDescDraft(event.target.value)}
              onBlur={commitDesc}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  commitDesc()
                }
              }}
            />
          </label>

          <AssigneeSlotEditor
            acp={acp}
            ui={ui}
            roleId={role.id}
            slot="primary"
            title={acp.label('主力', 'Primary')}
            value={role.primary}
            saving={saving}
            onChange={next => {
              if (next !== undefined) onUpdate(current => ({ ...current, primary: next }))
            }}
          />

          <AssigneeSlotEditor
            acp={acp}
            ui={ui}
            roleId={role.id}
            slot="backup"
            title={acp.label('替补', 'Backup')}
            value={role.backup}
            saving={saving}
            allowEmpty
            onChange={next => {
              onUpdate(current => {
                const updated: AssistantDispatchRole = { ...current }
                if (next === undefined) delete updated.backup
                else updated.backup = next
                return updated
              })
            }}
          />
        </div>
      )}
    </div>
  )
}
