/**
 * Per-program display labels for agent-supplied permission options and session
 * config options (`mode`, `thought_level`, `sandbox`, etc.).
 *
 * Follows the same contract as `login-method-text.ts`:
 * - Keyed by `configuredProgramKey(command)` (never the user-editable agent id),
 *   so renamed presets keep the same wording and aliases (`codebuddy` / `cbc`)
 *   share one table.
 * - Pure own-property lookup (`Object.hasOwn`); unknown programs or ids fall
 *   back silently to the agent's own verbatim text with no runtime translation
 *   or string matching against arbitrary English prose.
 * - One safety exception for `allow_always`: CodeBuddy reuses `optionId` and
 *   `kind` (`allow_always`) for both persistent `"Always Allow"` and
 *   session-scoped `"Allow for this session"` (`osascript` sandbox escalation),
 *   so that entry requires an exact match on the vendor `name` as well and
 *   falls back verbatim if upstream wording changes.
 */

import { configuredProgramKey } from '../protocol.ts'
import type { AgentView, PermissionAskKind } from '../protocol.ts'

/** Minimal store surface needed to resolve localized labels. */
export interface LabelSource {
  label(zh: string, en: string): string
}

interface Phrase {
  zh: string
  en: string
}

interface ChoiceWording {
  name: Phrase
  description?: Phrase
}

interface PermissionOptionWording {
  /** Direct label when `optionId` has one unambiguous meaning. */
  name?: Phrase
  /** Exact vendor-name map when one `optionId` carries multiple scopes. */
  byName?: Record<string, Phrase>
}

interface ProgramLabelTable {
  permissionOptions?: Record<string, PermissionOptionWording>
  configOptions?: Record<string, Phrase>
  configChoices?: Record<string, Record<string, ChoiceWording>>
}

const CODEBUDDY_LABELS: ProgramLabelTable = {
  permissionOptions: {
    allow: {
      byName: {
        Allow: { zh: '允许', en: 'Allow' },
        'Allow once': { zh: '允许一次', en: 'Allow once' },
      },
    },
    allow_always: {
      // CodeBuddy reuses `allow_always` for both persistent approval and
      // session-only osascript escalation; never guess scope from id alone.
      byName: {
        'Always Allow': { zh: '始终允许', en: 'Always Allow' },
        'Allow for this session': { zh: '本次会话允许', en: 'Allow for this session' },
      },
    },
    reject: {
      name: { zh: '拒绝', en: 'Reject' },
    },
    reject_and_exit_plan: {
      name: { zh: '退出计划模式', en: 'Exit plan mode' },
    },
  },
  configOptions: {
    mode: { zh: '权限模式', en: 'Permission Mode' },
    thought_level: { zh: '深度思考', en: 'Deep Thinking' },
    sandbox: { zh: '沙箱', en: 'Sandbox' },
    multitask: { zh: '多任务', en: 'Multitask' },
    delegate: { zh: '委派', en: 'Delegate' },
    context_window: { zh: '上下文', en: 'Context' },
    agent: { zh: '主 Agent', en: 'Main Agent' },
  },
  configChoices: {
    mode: {
      default: {
        name: { zh: '每次询问', en: 'Always Ask' },
        description: {
          zh: '首次使用每个工具时询问权限',
          en: 'Prompts for permission on first use of each tool',
        },
      },
      acceptEdits: {
        name: { zh: '自动接受编辑', en: 'Accept Edits' },
        description: {
          zh: '本次会话自动接受文件编辑权限',
          en: 'Automatically accepts file edit permissions for the session',
        },
      },
      plan: {
        name: { zh: '计划模式', en: 'Plan' },
        description: {
          zh: '只分析规划，不修改文件或执行命令',
          en: 'Agent can analyze but not modify files or execute commands',
        },
      },
      auto: {
        name: { zh: '自动审查', en: 'Auto' },
        description: {
          zh: '由 AI 审查本需审批的操作并决定允许或拒绝；审查失败仅拦截该操作，不会弹窗或退出自动模式',
          en: 'An AI reviewer checks each action that would otherwise ask for approval and approves or denies it. A failed review blocks only that action; it never falls back to a prompt or leaves auto mode.',
        },
      },
      dontAsk: {
        name: { zh: '不再询问', en: "Don't Ask" },
        description: {
          zh: '不显示权限弹窗；仅执行已预批准与安全的只读操作，其余需确认操作会被拒绝',
          en: 'Does not show permission prompts; pre-approved and safe read-only actions run, everything else that would prompt is denied',
        },
      },
      bypassPermissions: {
        name: { zh: '跳过权限确认', en: 'Bypass Permissions' },
        description: {
          zh: '跳过所有权限提示',
          en: 'Skips all permission prompts',
        },
      },
      fullAccess: {
        name: { zh: '完全访问', en: 'Full Access' },
        description: {
          zh: '跳过所有权限检查，包括所有 agent 的危险命令',
          en: 'Skips ALL permission checks including dangerous commands for all agents',
        },
      },
    },
    thought_level: {
      disabled: {
        name: { zh: '关闭', en: 'Off' },
        description: {
          zh: '常规回复，不启用扩展思考',
          en: 'Standard response without extended thinking',
        },
      },
      minimal: {
        name: { zh: '最低', en: 'Minimal' },
        description: {
          zh: '最简推理',
          en: 'Briefest reasoning',
        },
      },
      low: {
        name: { zh: '低', en: 'Low' },
        description: {
          zh: '轻量推理',
          en: 'Light reasoning',
        },
      },
      medium: {
        name: { zh: '中', en: 'Medium' },
        description: {
          zh: '均衡推理',
          en: 'Balanced reasoning',
        },
      },
      high: {
        name: { zh: '高', en: 'High' },
        description: {
          zh: '深度推理',
          en: 'Deep reasoning',
        },
      },
      xhigh: {
        name: { zh: '超高', en: 'X-High' },
        description: {
          zh: '极深推理',
          en: 'Very deep reasoning',
        },
      },
      max: {
        name: { zh: '最大', en: 'Max' },
        description: {
          zh: '最大推理强度',
          en: 'Maximum reasoning effort',
        },
      },
      enabled: {
        name: { zh: '开启（默认）', en: 'On (default)' },
        description: {
          zh: '使用模型默认推理强度',
          en: 'Use the model default effort',
        },
      },
    },
    sandbox: {
      true: {
        name: { zh: '沙箱环境', en: 'Sandbox Environment' },
        description: {
          zh: 'Bash/PowerShell 命令在沙箱中运行，访问宿主机需提权确认',
          en: 'Bash/PowerShell commands run inside the sandbox and require escalation to touch the host',
        },
      },
      false: {
        name: { zh: '本地环境', en: 'Local Environment' },
        description: {
          zh: '命令以完整用户权限运行（无沙箱隔离）',
          en: 'Commands run with full user permissions (no sandbox isolation)',
        },
      },
    },
  },
}

const PI_LABELS: ProgramLabelTable = {
  configChoices: {
    // pi-acp names its levels `Thinking: <level>` (it reuses the label for
    // both the thought option and the legacy `modes` mirror). The composer
    // already labels the axis, so the level itself is all a row should say.
    thought_level: {
      off: { name: { zh: '关闭', en: 'Off' } },
      minimal: { name: { zh: '最低', en: 'Minimal' } },
      low: { name: { zh: '低', en: 'Low' } },
      medium: { name: { zh: '中', en: 'Medium' } },
      high: { name: { zh: '高', en: 'High' } },
      xhigh: { name: { zh: '超高', en: 'X-High' } },
      max: { name: { zh: '最大', en: 'Max' } },
    },
  },
}

const PROGRAM_LABELS: Record<string, ProgramLabelTable> = {
  codebuddy: CODEBUDDY_LABELS,
  cbc: CODEBUDDY_LABELS,
  'pi-acp': PI_LABELS,
  pi: PI_LABELS,
}

function own<T>(table: Record<string, T> | undefined, key: string | undefined): T | undefined {
  if (table === undefined || key === undefined || key === '') return undefined
  return Object.hasOwn(table, key) ? table[key] : undefined
}

/** Resolve the configured program key for an agent id, or `''` when unknown. */
export function programKeyForAgent(
  agents: readonly Pick<AgentView, 'id' | 'command'>[],
  agentId: string | undefined,
): string {
  if (agentId === undefined) return ''
  const command = agents.find(agent => agent.id === agentId)?.command ?? ''
  return command === '' ? '' : configuredProgramKey(command)
}

/** Display label for one approval option; question options always stay verbatim. */
export function permissionOptionLabel(
  acp: LabelSource,
  program: string | undefined,
  option: { optionId: string; name: string },
  askKind?: PermissionAskKind,
): string {
  if (askKind === 'question') return option.name
  const table = own(PROGRAM_LABELS, program)
  const wording = own(table?.permissionOptions, option.optionId)
  if (wording === undefined) return option.name
  const scoped = own(wording.byName, option.name)
  if (scoped !== undefined) return acp.label(scoped.zh, scoped.en)
  if (wording.name !== undefined) return acp.label(wording.name.zh, wording.name.en)
  return option.name
}

/** Display label for one outer session config option name (e.g. `sandbox`). */
export function configOptionLabel(
  acp: LabelSource,
  program: string | undefined,
  configId: string,
  fallbackName: string,
): string {
  const phrase = own(own(PROGRAM_LABELS, program)?.configOptions, configId)
  return phrase === undefined ? fallbackName : acp.label(phrase.zh, phrase.en)
}

/** Display label and description for one choice inside a session config option. */
export function configChoiceText(
  acp: LabelSource,
  program: string | undefined,
  configId: string,
  choice: { id: string; name: string; description?: string },
): { name: string; description?: string } {
  const choices = own(own(PROGRAM_LABELS, program)?.configChoices, configId)
  const wording = own(choices, choice.id)
  if (wording === undefined) {
    return choice.description === undefined || choice.description === ''
      ? { name: choice.name }
      : { name: choice.name, description: choice.description }
  }
  // Never splice vendor prose under a localized label (same rule as `loginMethodText`).
  const description = wording.description === undefined
    ? undefined
    : acp.label(wording.description.zh, wording.description.en)
  return {
    name: acp.label(wording.name.zh, wording.name.en),
    ...(description === undefined || description === '' ? {} : { description }),
  }
}

const QODER_MULTIPLIER_RE = /^\d+(?:\.\d+)?×$/

/**
 * Display-time split for model names emitted by `qoder-agent-acp`
 * (`<displayName> · <source> · <priceFactor>×`): hides the `system` source
 * marker and pulls the trailing multiplier out so list rows can align it right.
 * Non-`qoder-agent-acp` programs and non-matching strings pass through verbatim.
 */
export function formatModelChoiceLabel(
  program: string | undefined,
  rawName: string,
): { label: string; trailing?: string; inline: string } {
  if (program !== 'qoder-agent-acp') return { label: rawName, inline: rawName }
  const parts = rawName.split(' · ')
  if (parts.length < 2) return { label: rawName, inline: rawName }
  let trailing: string | undefined
  if (QODER_MULTIPLIER_RE.test(parts[parts.length - 1]!)) {
    trailing = parts.pop()
  }
  if (parts.length >= 2 && parts[parts.length - 1] === 'system') {
    parts.pop()
  }
  const label = parts.join(' · ')
  if (label.trim() === '') return { label: rawName, inline: rawName }
  const inline = trailing === undefined ? label : `${label} · ${trailing}`
  return trailing === undefined ? { label, inline } : { label, trailing, inline }
}
