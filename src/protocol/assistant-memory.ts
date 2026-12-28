/**
 * Pure protocol contract, validators, and prompt-formatting helpers for the
 * personal assistant's two-layer Markdown memory (`user_profile.md` +
 * per-workspace `project_memory.md`).
 *
 * Pure module: types, constants, and side-effect-free helpers only — no Node
 * APIs, no browser globals, no ACP SDK runtime values.
 */

export const ASSISTANT_MEMORY_DIR = 'memory'
export const ASSISTANT_MEMORY_PROJECTS_DIR = 'projects'
export const ASSISTANT_MEMORY_GLOBAL_FILE = 'user_profile.md'
export const ASSISTANT_MEMORY_PROJECT_FILE = 'project_memory.md'
export const ASSISTANT_MEMORY_META_FILE = 'memory-meta.json'
export const ASSISTANT_MEMORY_META_VERSION = 1
export const ASSISTANT_ACP_HISTORY_FILE = 'assistant-acp-history.json'
export const ASSISTANT_ACP_HISTORY_VERSION = 1

export const ASSISTANT_MEMORY_MAX_BYTES = 8 * 1024
export const ASSISTANT_MEMORY_INDEX_MAX_ITEMS = 32
export const ASSISTANT_MEMORY_DEFAULT_EXTRACT_EVERY_TURNS = 4
export const ASSISTANT_MEMORY_MIN_EXTRACT_TURNS = 1
export const ASSISTANT_MEMORY_MAX_EXTRACT_TURNS = 20
export const ASSISTANT_MEMORY_DEFAULT_EXTRACT_IDLE_MS = 90_000
export const ASSISTANT_MEMORY_MIN_EXTRACT_IDLE_MS = 10_000
export const ASSISTANT_MEMORY_MAX_EXTRACT_IDLE_MS = 3_600_000
export const ASSISTANT_MEMORY_EXTRACT_MAX_INPUT_CHARS = 24_000
export const ASSISTANT_MEMORY_RECOMMENDED_EFFORT = 'low'

export type AssistantMemoryScope = 'global' | 'project'
export type AssistantMemoryExtractMode = 'follow' | 'native' | 'acp'

export interface AssistantMemoryModelRef {
  provider: string
  model: string
}

/** Durable memory preferences nested under `AssistantSettings.memory`. */
export interface AssistantMemorySettings {
  /** Master switch for memory tools and context injection (default true). */
  enabled?: boolean
  /** Background throttled extraction toggle (default true). */
  autoExtract?: boolean
  /** Number of completed turns before triggering extraction (default 4). */
  extractEveryTurns?: number
  /** Idle debounce window before background extraction runs (default 90_000 ms). */
  extractIdleMs?: number
  /** Extraction model source: follow assistant, explicit native LLM, or explicit ACP agent. */
  extractMode?: AssistantMemoryExtractMode
  /** Native model ref when `extractMode === 'native'` (never `provider === 'acp'`). */
  extractNativeModel?: AssistantMemoryModelRef
  /** Reasoning effort when `extractMode === 'native'`. */
  extractNativeEffort?: string
  /** ACP agent id when `extractMode === 'acp'`. */
  extractAcpAgentId?: string
  /** ACP model choice when `extractMode === 'acp'`. */
  extractAcpModel?: string
  /** Reasoning effort when `extractMode === 'acp'`. */
  extractAcpEffort?: string
}

export type AssistantMemorySettingsPatch = {
  enabled?: boolean | null
  autoExtract?: boolean | null
  extractEveryTurns?: number | null
  extractIdleMs?: number | null
  extractMode?: AssistantMemoryExtractMode | null
  extractNativeModel?: AssistantMemoryModelRef | null
  extractNativeEffort?: string | null
  extractAcpAgentId?: string | null
  extractAcpModel?: string | null
  extractAcpEffort?: string | null
}

/** Normalized runtime view with defaults resolved. */
export interface ResolvedAssistantMemorySettings {
  enabled: boolean
  autoExtract: boolean
  extractEveryTurns: number
  extractIdleMs: number
  extractMode: AssistantMemoryExtractMode
  extractNativeModel?: AssistantMemoryModelRef
  extractNativeEffort?: string
  extractAcpAgentId?: string
  extractAcpModel?: string
  extractAcpEffort?: string
}

export const DEFAULT_ASSISTANT_MEMORY_SETTINGS: ResolvedAssistantMemorySettings = {
  enabled: true,
  autoExtract: true,
  extractEveryTurns: ASSISTANT_MEMORY_DEFAULT_EXTRACT_EVERY_TURNS,
  extractIdleMs: ASSISTANT_MEMORY_DEFAULT_EXTRACT_IDLE_MS,
  extractMode: 'follow',
}

export interface AssistantMemoryEntryMeta {
  scope: AssistantMemoryScope
  workspaceId?: string
  workspaceKey?: string
  bytes: number
  maxBytes: number
  updatedAt?: number
  hash?: string
  hasBackup: boolean
  exists: boolean
}

export interface AssistantMemoryDocument extends AssistantMemoryEntryMeta {
  content: string
}

export interface AssistantMemoryListResult {
  global: AssistantMemoryEntryMeta
  projects: AssistantMemoryEntryMeta[]
}

export interface AssistantMemoryWriteRequest {
  scope: AssistantMemoryScope
  workspaceId?: string
  content: string
  /** Optimistic concurrency guard from the caller's last read (empty string means expected missing/empty). */
  expectedHash?: string
  /** True only for UI manual edits: warn on sensitive matches instead of blocking save. */
  allowSensitiveWarning?: boolean
}

export type AssistantMemoryWriteErrorCode =
  | 'invalid_params'
  | 'disabled'
  | 'size_exceeded'
  | 'sensitive_content'
  | 'conflict'
  | 'not_found'
  | 'persist_failed'

export type AssistantMemoryWriteResult =
  | {
      ok: true
      document: AssistantMemoryDocument
      warning?: string
    }
  | {
      ok: false
      error: AssistantMemoryWriteErrorCode
      message: string
      current?: AssistantMemoryDocument
    }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cleanOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function cleanModelRef(value: unknown): AssistantMemoryModelRef | undefined {
  if (!isRecord(value)) return undefined
  const provider = cleanOptionalString(value.provider)
  const model = cleanOptionalString(value.model)
  if (provider === undefined || model === undefined || provider === 'acp') return undefined
  if (provider.length > 128 || model.length > 256) return undefined
  return { provider, model }
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

/** Resolve raw optional `AssistantMemorySettings` into explicit defaults. */
export function resolveAssistantMemorySettings(raw: AssistantMemorySettings | undefined): ResolvedAssistantMemorySettings {
  const mode: AssistantMemoryExtractMode =
    raw?.extractMode === 'native' || raw?.extractMode === 'acp' ? raw.extractMode : 'follow'
  const out: ResolvedAssistantMemorySettings = {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : true,
    autoExtract: typeof raw?.autoExtract === 'boolean' ? raw.autoExtract : true,
    extractEveryTurns: clampInt(
      raw?.extractEveryTurns,
      ASSISTANT_MEMORY_MIN_EXTRACT_TURNS,
      ASSISTANT_MEMORY_MAX_EXTRACT_TURNS,
      ASSISTANT_MEMORY_DEFAULT_EXTRACT_EVERY_TURNS,
    ),
    extractIdleMs: clampInt(
      raw?.extractIdleMs,
      ASSISTANT_MEMORY_MIN_EXTRACT_IDLE_MS,
      ASSISTANT_MEMORY_MAX_EXTRACT_IDLE_MS,
      ASSISTANT_MEMORY_DEFAULT_EXTRACT_IDLE_MS,
    ),
    extractMode: mode,
  }
  const nativeModel = cleanModelRef(raw?.extractNativeModel)
  if (nativeModel !== undefined) out.extractNativeModel = nativeModel
  const nativeEffort = cleanOptionalString(raw?.extractNativeEffort)
  if (nativeEffort !== undefined && nativeModel !== undefined) out.extractNativeEffort = nativeEffort
  const acpAgentId = cleanOptionalString(raw?.extractAcpAgentId)
  if (acpAgentId !== undefined) {
    out.extractAcpAgentId = acpAgentId
    const acpModel = cleanOptionalString(raw?.extractAcpModel)
    if (acpModel !== undefined) out.extractAcpModel = acpModel
    const acpEffort = cleanOptionalString(raw?.extractAcpEffort)
    if (acpEffort !== undefined) out.extractAcpEffort = acpEffort
  }
  return out
}

/** Normalize persisted memory settings (dropping default-valued optional keys). */
export function normalizeAssistantMemorySettings(raw: unknown): AssistantMemorySettings | undefined {
  if (!isRecord(raw)) return undefined
  const out: AssistantMemorySettings = {}
  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled
  if (typeof raw.autoExtract === 'boolean') out.autoExtract = raw.autoExtract
  if (typeof raw.extractEveryTurns === 'number' && Number.isFinite(raw.extractEveryTurns)) {
    out.extractEveryTurns = clampInt(
      raw.extractEveryTurns,
      ASSISTANT_MEMORY_MIN_EXTRACT_TURNS,
      ASSISTANT_MEMORY_MAX_EXTRACT_TURNS,
      ASSISTANT_MEMORY_DEFAULT_EXTRACT_EVERY_TURNS,
    )
  }
  if (typeof raw.extractIdleMs === 'number' && Number.isFinite(raw.extractIdleMs)) {
    out.extractIdleMs = clampInt(
      raw.extractIdleMs,
      ASSISTANT_MEMORY_MIN_EXTRACT_IDLE_MS,
      ASSISTANT_MEMORY_MAX_EXTRACT_IDLE_MS,
      ASSISTANT_MEMORY_DEFAULT_EXTRACT_IDLE_MS,
    )
  }
  if (raw.extractMode === 'follow' || raw.extractMode === 'native' || raw.extractMode === 'acp') {
    out.extractMode = raw.extractMode
  }
  const nativeModel = cleanModelRef(raw.extractNativeModel)
  if (nativeModel !== undefined) {
    out.extractNativeModel = nativeModel
    const effort = cleanOptionalString(raw.extractNativeEffort)
    if (effort !== undefined) out.extractNativeEffort = effort
  }
  const acpAgentId = cleanOptionalString(raw.extractAcpAgentId)
  if (acpAgentId !== undefined) {
    out.extractAcpAgentId = acpAgentId
    const acpModel = cleanOptionalString(raw.extractAcpModel)
    if (acpModel !== undefined) out.extractAcpModel = acpModel
    const acpEffort = cleanOptionalString(raw.extractAcpEffort)
    if (acpEffort !== undefined) out.extractAcpEffort = acpEffort
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/** Apply a partial patch to `AssistantMemorySettings`; `null` clears optional overrides. */
export function applyAssistantMemorySettingsPatch(
  current: AssistantMemorySettings | undefined,
  patch: AssistantMemorySettingsPatch,
): AssistantMemorySettings | undefined {
  const next: AssistantMemorySettings = { ...(current ?? {}) }
  if (patch.enabled === null) delete next.enabled
  else if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled
  if (patch.autoExtract === null) delete next.autoExtract
  else if (typeof patch.autoExtract === 'boolean') next.autoExtract = patch.autoExtract
  if (patch.extractEveryTurns === null) delete next.extractEveryTurns
  else if (typeof patch.extractEveryTurns === 'number' && Number.isFinite(patch.extractEveryTurns)) {
    next.extractEveryTurns = clampInt(
      patch.extractEveryTurns,
      ASSISTANT_MEMORY_MIN_EXTRACT_TURNS,
      ASSISTANT_MEMORY_MAX_EXTRACT_TURNS,
      ASSISTANT_MEMORY_DEFAULT_EXTRACT_EVERY_TURNS,
    )
  }
  if (patch.extractIdleMs === null) delete next.extractIdleMs
  else if (typeof patch.extractIdleMs === 'number' && Number.isFinite(patch.extractIdleMs)) {
    next.extractIdleMs = clampInt(
      patch.extractIdleMs,
      ASSISTANT_MEMORY_MIN_EXTRACT_IDLE_MS,
      ASSISTANT_MEMORY_MAX_EXTRACT_IDLE_MS,
      ASSISTANT_MEMORY_DEFAULT_EXTRACT_IDLE_MS,
    )
  }
  if (patch.extractMode === null || patch.extractMode === 'follow') {
    delete next.extractMode
  } else if (patch.extractMode === 'native' || patch.extractMode === 'acp') {
    next.extractMode = patch.extractMode
  }

  const prevNative = next.extractNativeModel
  if (patch.extractNativeModel !== undefined) {
    if (patch.extractNativeModel === null) {
      delete next.extractNativeModel
      delete next.extractNativeEffort
    } else {
      const cleaned = cleanModelRef(patch.extractNativeModel)
      if (cleaned === undefined) {
        delete next.extractNativeModel
        delete next.extractNativeEffort
      } else {
        next.extractNativeModel = cleaned
        const changed = prevNative === undefined || prevNative.provider !== cleaned.provider || prevNative.model !== cleaned.model
        if (changed && patch.extractNativeEffort === undefined) delete next.extractNativeEffort
      }
    }
  }
  if (next.extractNativeModel === undefined) {
    delete next.extractNativeEffort
  } else if (patch.extractNativeEffort !== undefined) {
    const cleaned = patch.extractNativeEffort === null ? undefined : cleanOptionalString(patch.extractNativeEffort)
    if (cleaned === undefined) delete next.extractNativeEffort
    else next.extractNativeEffort = cleaned
  }

  const prevAgent = next.extractAcpAgentId
  if (patch.extractAcpAgentId !== undefined) {
    const cleaned = patch.extractAcpAgentId === null ? undefined : cleanOptionalString(patch.extractAcpAgentId)
    if (cleaned === undefined) {
      delete next.extractAcpAgentId
      delete next.extractAcpModel
      delete next.extractAcpEffort
    } else {
      next.extractAcpAgentId = cleaned
      if (cleaned !== prevAgent) {
        if (patch.extractAcpModel === undefined) delete next.extractAcpModel
        if (patch.extractAcpEffort === undefined) delete next.extractAcpEffort
      }
    }
  }
  if (next.extractAcpAgentId === undefined) {
    delete next.extractAcpModel
    delete next.extractAcpEffort
  } else {
    if (patch.extractAcpModel !== undefined) {
      const cleaned = patch.extractAcpModel === null ? undefined : cleanOptionalString(patch.extractAcpModel)
      if (cleaned === undefined) delete next.extractAcpModel
      else next.extractAcpModel = cleaned
    }
    if (patch.extractAcpEffort !== undefined) {
      const cleaned = patch.extractAcpEffort === null ? undefined : cleanOptionalString(patch.extractAcpEffort)
      if (cleaned === undefined) delete next.extractAcpEffort
      else next.extractAcpEffort = cleaned
    }
  }

  return Object.keys(next).length === 0 ? undefined : next
}

/** Validate untrusted `memory` sub-object in `assistant/settings-set`. */
export function validateAssistantMemorySettingsPatch(
  raw: unknown,
): { ok: true; patch: AssistantMemorySettingsPatch | null } | { ok: false; message: string } {
  if (raw === null) return { ok: true, patch: null }
  if (!isRecord(raw)) return { ok: false, message: 'memory must be an object or null' }
  const patch: AssistantMemorySettingsPatch = {}
  const checkBool = (key: 'enabled' | 'autoExtract'): string | undefined => {
    const val = raw[key]
    if (val === undefined) return undefined
    if (val !== null && typeof val !== 'boolean') return `memory.${key} must be a boolean or null`
    patch[key] = val
    return undefined
  }
  const checkNum = (key: 'extractEveryTurns' | 'extractIdleMs', min: number, max: number): string | undefined => {
    const val = raw[key]
    if (val === undefined) return undefined
    if (val === null) {
      patch[key] = null
      return undefined
    }
    if (typeof val !== 'number' || !Number.isFinite(val)) return `memory.${key} must be a finite number or null`
    if (val < min || val > max) return `memory.${key} must be between ${String(min)} and ${String(max)}`
    patch[key] = Math.round(val)
    return undefined
  }
  const checkStr = (key: 'extractNativeEffort' | 'extractAcpAgentId' | 'extractAcpModel' | 'extractAcpEffort'): string | undefined => {
    const val = raw[key]
    if (val === undefined) return undefined
    if (val !== null && typeof val !== 'string') return `memory.${key} must be a string or null`
    if (typeof val === 'string' && val.length > 256) return `memory.${key} is too long`
    patch[key] = val
    return undefined
  }
  const checkMode = (): string | undefined => {
    const val = raw.extractMode
    if (val === undefined) return undefined
    if (val === null || val === 'follow' || val === 'native' || val === 'acp') {
      patch.extractMode = val
      return undefined
    }
    return 'memory.extractMode must be "follow", "native", "acp", or null'
  }
  const checkModel = (): string | undefined => {
    const val = raw.extractNativeModel
    if (val === undefined) return undefined
    if (val === null) {
      patch.extractNativeModel = null
      return undefined
    }
    if (!isRecord(val) || typeof val.provider !== 'string' || typeof val.model !== 'string') {
      return 'memory.extractNativeModel requires string provider and model'
    }
    const provider = val.provider.trim()
    const model = val.model.trim()
    if (provider === '' || model === '') return 'memory.extractNativeModel requires non-empty provider and model'
    if (provider === 'acp') return 'memory.extractNativeModel must reference a native provider, not "acp"'
    if (provider.length > 128 || model.length > 256) return 'memory.extractNativeModel is too long'
    patch.extractNativeModel = { provider, model }
    return undefined
  }
  const err =
    checkBool('enabled')
    ?? checkBool('autoExtract')
    ?? checkNum('extractEveryTurns', ASSISTANT_MEMORY_MIN_EXTRACT_TURNS, ASSISTANT_MEMORY_MAX_EXTRACT_TURNS)
    ?? checkNum('extractIdleMs', ASSISTANT_MEMORY_MIN_EXTRACT_IDLE_MS, ASSISTANT_MEMORY_MAX_EXTRACT_IDLE_MS)
    ?? checkMode()
    ?? checkModel()
    ?? checkStr('extractNativeEffort')
    ?? checkStr('extractAcpAgentId')
    ?? checkStr('extractAcpModel')
    ?? checkStr('extractAcpEffort')
  if (err !== undefined) return { ok: false, message: err }
  return { ok: true, patch }
}

/** Validate a workspace id for project-scoped memory lookups/writes. */
export function validateMemoryWorkspaceId(raw: unknown): { ok: true; workspaceId: string } | { ok: false; message: string } {
  if (typeof raw !== 'string') return { ok: false, message: 'workspaceId must be a string' }
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.length > 512) return { ok: false, message: 'workspaceId must be 1–512 characters' }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return { ok: false, message: 'workspaceId contains control characters' }
  return { ok: true, workspaceId: trimmed }
}

/** Compute exact UTF-8 byte length without requiring Node `Buffer` (safe in browser). */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

const SENSITIVE_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'private key block', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: 'OpenAI/Anthropic-style API key', pattern: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/ },
  { label: 'Stripe key', pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/ },
  { label: 'GitHub token', pattern: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  { label: 'GitLab token', pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { label: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { label: 'AWS access key id', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'Slack token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/ },
  { label: 'npm token', pattern: /\bnpm_[A-Za-z0-9]{20,}\b/ },
  { label: 'HuggingFace token', pattern: /\bhf_[A-Za-z0-9]{20,}\b/ },
  { label: 'webhook signing secret', pattern: /\bwhsec_[A-Za-z0-9]{16,}\b/ },
  { label: 'JWT token', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { label: 'Bearer/Basic auth header', pattern: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/-]{16,}=*/i },
  { label: 'URL embedded credentials', pattern: /:\/\/[^\s/:@]+:[^\s/@]+@/ },
  {
    label: 'explicit credential assignment',
    pattern: /\b(?:password|passwd|api[_-]?key|secret[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|token)\s*[:=]\s*["']?(?!process\.env\.|\$\{|<[a-z]|your[-_]|example|placeholder)[^\s"',;]{8,}/i,
  },
]

/** Detect likely secrets/credentials before persisting assistant memory. */
export function findSensitiveMemoryMatch(text: string): string | undefined {
  for (const rule of SENSITIVE_PATTERNS) {
    if (rule.pattern.test(text)) return rule.label
  }
  return undefined
}

/** Build a prompt-safe, cache-friendly memory block (no dynamic timestamps inside). */
export function formatAssistantMemoryContext(input: {
  globalContent: string
  projects: ReadonlyArray<{ workspaceId: string; title?: string; bytes: number }>
  tag?: 'assistant-memory' | 'memory-update'
}): string {
  const tag = input.tag ?? 'assistant-memory'
  const sections: string[] = []
  const globalTrimmed = input.globalContent.trim()
  if (globalTrimmed !== '') {
    sections.push(`## Global Memory (user_profile.md)\n${globalTrimmed}`)
  }
  if (input.projects.length > 0) {
    const shown = input.projects.slice(0, ASSISTANT_MEMORY_INDEX_MAX_ITEMS)
    const lines = shown.map(item => {
      const label = item.title !== undefined && item.title !== '' ? `${item.title} (${item.workspaceId})` : item.workspaceId
      return `- ${label} — ${String(item.bytes)} bytes`
    })
    if (input.projects.length > shown.length) {
      lines.push(`- ... (${String(input.projects.length - shown.length)} more; call \`assistant_memory_list\`)`)
    }
    sections.push(`## Project Memory Index (read on demand via \`assistant_memory_read\`)\n${lines.join('\n')}`)
  }
  if (sections.length === 0) return ''
  return `<${tag}>\n${sections.join('\n\n')}\n</${tag}>`
}

/** Build a safe, readable slug for a project memory directory name (caller appends short hash). */
export function workspaceSlugOf(workspaceId: string): string {
  const base = workspaceId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return base === '' ? 'workspace' : base
}
