/**
 * Failure-diagnostics composition: turn facts the host already holds into ONE
 * bounded, copy-pasteable report.
 *
 * WHY IT IS A SEPARATE MODULE: the collection half is trivial (read a field),
 * but the RULES are not — what may be included, what must be redacted, and how
 * each section is worded for a maintainer reading pasted text with no access to
 * the machine. Those rules are pure and belong where they can be tested
 * without spawning an agent.
 *
 * THE ONE RULE THAT MATTERS: an agent's environment is arbitrary user
 * configuration and routinely holds credentials. Only the KEY NAMES ever leave
 * this module (see {@link diagnosticsText}); a value must never be reachable
 * through any exported function here, not even truncated.
 */
import type {
  AcpAgentDiagnostics,
  AcpDiagnosticsSnapshot,
  AcpDiagnosticsTrigger,
  AcpDiagnosticsTriggerKind,
  AcpSessionDiagnostics,
  AcpTranscriptFrameSummary,
  DiagnosticsReportFile,
} from '../protocol.ts'
import {
  DIAGNOSTICS_FRAME_PREVIEW_CHARS,
  DIAGNOSTICS_STDERR_LINES,
  DIAGNOSTICS_TRANSCRIPT_FRAMES,
} from '../protocol.ts'

/** Cap one stderr line for the report; a stack frame can be enormous. */
const STDERR_LINE_MAX = 400

/** Longest session / agent field the report echoes verbatim. */
const FIELD_MAX = 200

function clip(value: string, max = FIELD_MAX): string {
  const oneLine = value.replace(/\r?\n/g, ' ⏎ ')
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max)}…`
}

/**
 * Reduce one raw `session/update` payload to a summary.
 *
 * Deliberately shape-driven: every ACP agent invents its own `_meta`, and a
 * summarizer that special-cased one of them would go silent on the next. The
 * stable half is the discriminator, the tool call id and the status; the free
 * text is capped so one chatty frame cannot fill the report.
 */
export function summarizeFrame(raw: unknown, seq: number, at?: number): AcpTranscriptFrameSummary {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { seq, kind: '(non-object)', ...(at === undefined ? {} : { at }), preview: clip(String(raw), DIAGNOSTICS_FRAME_PREVIEW_CHARS) }
  }
  const row = raw as Record<string, unknown>
  const kind = typeof row.sessionUpdate === 'string' && row.sessionUpdate !== '' ? row.sessionUpdate : '(none)'
  const summary: AcpTranscriptFrameSummary = { seq, kind, ...(at === undefined ? {} : { at }) }
  const toolCallId = stringAt(row, 'toolCallId')
  if (toolCallId !== undefined) summary.toolCallId = toolCallId
  // `status` sits at the top level for a `tool_call_update` and inside `state`
  // for CodeBuddy-shaped agents; both are the same fact to a reader.
  const status = stringAt(row, 'status') ?? stringAt(row, 'state')
  if (status !== undefined) summary.toolStatus = status
  const preview = framePreview(row)
  if (preview !== undefined) summary.preview = preview
  return summary
}

function stringAt(row: Record<string, unknown>, key: string): string | undefined {
  const value = row[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * The frame's own words, wherever this agent put them.
 *
 * ACP text lives in `content.text` for prose and `rawInput` / `input` /
 * `arguments` for tool arguments; the search is shallow on purpose (nested
 * `_meta` is an agent private shape, and guessing at it produces noise).
 */
function framePreview(row: Record<string, unknown>): string | undefined {
  const candidates: unknown[] = [row.content, row.text, row.rawInput, row.input, row.arguments, row.title, row.name]
  for (const candidate of candidates) {
    const text = textOf(candidate)
    if (text !== undefined && text !== '') return clip(text, DIAGNOSTICS_FRAME_PREVIEW_CHARS)
  }
  return undefined
}

function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const item of value) {
      const text = textOf(item)
      if (text !== undefined && text !== '') parts.push(text)
    }
    return parts.length === 0 ? undefined : parts.join(' ')
  }
  if (typeof value === 'object' && value !== null) {
    const row = value as Record<string, unknown>
    for (const key of ['text', 'content', 'command', 'path', 'filePath', 'pattern', 'query', 'url', 'description', 'title']) {
      const text = textOf(row[key])
      if (text !== undefined && text !== '') return text
    }
    return undefined
  }
  return undefined
}

/** Bind a session's collected facts into the wire shape (frames truncated here). */
export function buildSessionDiagnostics(
  facts: Omit<AcpSessionDiagnostics, 'recentFrames' | 'transcriptFrames'>,
  frames: Array<{ seq: number; update: unknown }>,
  at?: (seq: number) => number | undefined,
): AcpSessionDiagnostics {
  const tail = frames.slice(-DIAGNOSTICS_TRANSCRIPT_FRAMES)
  return {
    ...facts,
    transcriptFrames: frames.length,
    recentFrames: tail.map(entry => summarizeFrame(entry.update, entry.seq, at?.(entry.seq))),
  }
}

/** Bind one agent's collected facts into the wire shape (tail truncated here). */
export function buildAgentDiagnostics(
  facts: Omit<AcpAgentDiagnostics, 'stderrTail' | 'envKeys'>,
  stderr: readonly string[],
  env: Record<string, string> | undefined,
): AcpAgentDiagnostics {
  return {
    ...facts,
    stderrTail: stderr.slice(-DIAGNOSTICS_STDERR_LINES).map(line => clip(line, STDERR_LINE_MAX)),
    // KEYS ONLY. See the module header: values are credentials often enough
    // that they must not be reachable from any path this module can produce.
    envKeys: env === undefined ? [] : Object.keys(env).sort(),
  }
}

function seconds(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return 'unknown'
  return `${(ms / 1000).toFixed(1)}s`
}

function clock(epochMs: number | undefined): string {
  if (epochMs === undefined || !Number.isFinite(epochMs)) return 'unknown'
  return `${new Date(epochMs).toISOString()} (${new Date(epochMs).toLocaleString()})`
}

/** What a redacted value becomes. */
const MASK = '***'

/**
 * A KEY NAME that marks the value after it as a credential.
 *
 * Two shapes, because both are real and they pull in opposite directions:
 * - SEGMENTED (`OPENAI_API_KEY`, `X-Api-Key`, `client_secret`): the strict form
 *   that must not match prose.
 * - GLUED (`PGPASSWORD`, `MYTOKEN`, `dbpassword`) and DOTTED (`db.password`):
 *   no separator at all, so the word is matched as a direct suffix. These are
 *   how `.env` files and config objects actually spell things, and leaving them
 *   out let real passwords through.
 *
 * The trailing `(?![A-Za-z0-9_])` keeps `secretary` and the token COUNT
 * `input_tokens` out for the same reason: the name must END there.
 */
/** The credential words, shared by every spelling of a key name. */
const SECRET_WORDS = String.raw`(?:api[_-]?key|apikey|access[_-]?key|secret|token|password|passwd|pwd|credential|authorization|auth[_-]?key)`

/**
 * Either spelling, wrapped in ONE group so a caller's `(name)(separator)(value)`
 * captures stay aligned: an unwrapped `a|b` alternation would change the group
 * numbering and silently drop the separator.
 *
 * The glued form allows ANY leading word characters, which is what makes
 * `PGPASSWORD` / `MYTOKEN` / `dbpassword` match. It cannot swallow `node`,
 * because the verdict still requires a credential WORD at the end followed by
 * `:`/`=` and a value — `node M:\…` ends in `node`, not in a secret word.
 */
const SECRET_NAME = String.raw`(?:[A-Za-z0-9._-]*${SECRET_WORDS}(?![A-Za-z0-9_]))`

/** Does this value look like an opaque token rather than an English word? */
function looksLikeToken(value: string): boolean {
  if (value.length >= 20) return true
  if (/[0-9]/.test(value)) return true
  // A random token mixes cases; `authentication` does not.
  return /[A-Z]/.test(value) && /[a-z]/.test(value)
}

/**
 * Mask credential-shaped text in anything headed for the clipboard.
 *
 * WHY THIS IS NOT JUST ABOUT `env`: the report is written to disk and handed to
 * a stranger. Secrets reach it through several doors — the launch command
 * (`--api-key sk-…`), the agent's own stderr (an SDK echoing the request it
 * failed on, headers included), a tool frame's arguments (`curl -H
 * 'Authorization: Bearer …'`), an agent that `cat`s a `.env` into a tool result,
 * and a JSON config or error body (`{"api_key": "…"}`). Every one of those is
 * free text, so the rule has to be textual.
 *
 * The hard part is the OTHER side: a report that mangles an ordinary path is
 * useless, and cwd is often the most important evidence in it. So each rule
 * names exactly what it takes, and the loose "long blob" net excludes both hex
 * digests and anything containing a path separator.
 */
export function redactSecrets(text: string, options: { longBlobs?: boolean } = {}): string {
  const longBlobs = options.longBlobs !== false
  // `"api_key": "…"` / `'token': '…'`: the closing quote sits between the name
  // and the colon, which every unquoted rule below cannot cross. Handled first,
  // rebuilding the key and separator verbatim and replacing only the value.
  const quoted = new RegExp(
    String.raw`(["']?)(${SECRET_NAME})\1(\s*[:=]\s*)(["'])([^"'\n]{4,400})\4`,
    'gi',
  )
  const redacted = text
    .replace(quoted, (_match, quote: string, name: string, separator: string, valueQuote: string) =>
      `${quote}${name}${quote}${separator}${valueQuote}${MASK}${valueQuote}`)
    // `Authorization: Bearer …` / `X-Api-Key: …`: the WHOLE header value goes,
    // scheme included, so no stray `Bearer` survives next to a masked token.
    // Restricted to a real header line (line start or after punctuation) so an
    // English sentence like "Basic authentication failed" is left alone.
    .replace(/((?:^|[\s"'(=:[,])authorization\s*:\s*)(?:[A-Za-z]+\s+)?([^\s"',;]{6,})/gi,
      (_match, prefix: string) => `${prefix}${MASK}`)
    // `API_KEY=...` / `X-Api-Key: ...` / `client_secret: ...`, unquoted values.
    .replace(new RegExp(String.raw`(\b${SECRET_NAME}\s*[:=]\s*)(["']?)([^\s"',;]{6,})\2`, 'gi'),
      (_match, prefix: string, quote: string) => `${prefix}${quote}${MASK}${quote}`)
    // `--api-key sk-xxx` / `--token xxx`: keep the flag, drop the value.
    .replace(new RegExp(String.raw`((?:--?|[/])${SECRET_NAME}(?:=|\s+))(["']?)([^\s"']{6,})\2`, 'gi'),
      (_match, prefix: string, quote: string) => `${prefix}${quote}${MASK}${quote}`)
    // `sk-…` / `ghp_…` / `xoxb-…` / `AKIA…` style tokens standing on their own.
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghs|xox[baprs]|AKIA)[-_][A-Za-z0-9_-]{8,}\b/g, MASK)
    // `Bearer <token>` with no header name. Gated on the value looking like a
    // token, so the phrase "bearer of bad news" survives.
    .replace(/\b(Bearer|Basic)(\s+)([A-Za-z0-9._~+/-]{6,}=*)/gi,
      (match, scheme: string, space: string, value: string) => (looksLikeToken(value) ? `${scheme}${space}${MASK}` : match))
  // A long opaque blob is the last net, and the only one with a deliberate
  // carve-out — see `redactCommandLine` for when it is skipped entirely.
  //
  // KNOWN LIMIT, stated rather than papered over: this net only fires past 40
  // characters, so a SHORT free-standing secret (a 28-character passphrase, a
  // bare 20-character token) is not caught here. Every keyed form
  // (`PASSWORD=…`, `"token": "…"`, `--api-key …`) is caught by the rules above,
  // which is how such values actually reach a report; catching unlabelled short
  // strings would mean masking ordinary prose. The report therefore ends with a
  // "skim before posting" line.
  if (!longBlobs) return redacted
  return redacted.replace(/\b[A-Za-z0-9+_=-]{40,}\b/g, match => {
    if (/^[0-9a-fA-F]+$/.test(match)) return match
    if (/^[a-z]{2,}(?:-[a-z]{2,}){2,}$/.test(match)) return looksLikePassphrase(match) ? MASK : match
    return MASK
  })
}

/**
 * Redact a LAUNCH COMMAND line: the same rules, minus the long-blob net.
 *
 * WHY THE EXCEPTION: a command name (`dsh-ntr-definitely-not-a-real-binary`) is
 * shape-identical to a hyphenated passphrase, and it is the single most useful
 * line in a failed-start report — masking it turns "the program is not
 * installed" into "something was wrong". A secret ARRIVES on a command line as a
 * flag VALUE (`--api-key sk-…`), and that is still caught here by the flag rule.
 * Everything else on the line is program names and paths.
 */
export function redactCommandLine(text: string): string {
  return redactSecrets(text, { longBlobs: false })
}

/**
 * Whether a hyphenated lowercase run reads as a PASSPHRASE rather than a name.
 *
 * Both are long, lowercase and hyphenated, so the discriminator has to be the
 * WORD SHAPE. A passphrase is a few DICTIONARY words — long, no repetition, no
 * tooling vocabulary. A command name is built from short fragments and often
 * carries a tool-ish token (`bin`, `cli`, `node`, `exe`, `v2`, `xyz`).
 *
 * The bias is deliberate and stated: a masked command name still leaves the
 * stderr tail and the failure message readable, while a leaked passphrase is
 * unrecoverable.
 */
function looksLikePassphrase(value: string): boolean {
  const segments = value.split('-')
  if (segments.length < 4) return false
  // Digits mean a version, a build id or a flag — not prose.
  if (/[0-9]/.test(value)) return false
  // Tooling vocabulary is a strong signal for "this is a program name".
  if (segments.some(segment => TOOL_SEGMENTS.has(segment))) return false
  return segments.every(segment => segment.length >= 4)
}

/** Fragments that appear in program names, never in a passphrase. */
const TOOL_SEGMENTS = new Set(['bin', 'cli', 'exe', 'cmd', 'node', 'npm', 'npx', 'lib', 'src', 'app', 'dev', 'tool', 'tools', 'agent', 'acp', 'mcp', 'api', 'sdk', 'js', 'ts'])


function triggerBlock(trigger: AcpDiagnosticsTrigger): string[] {
  const lines = [
    '## Failure',
    `kind    : ${trigger.kind}`,
    `agent   : ${trigger.agentId}`,
  ]
  // One line per affected conversation: a crash that took three chats down must
  // show all three, or the reader cannot tell a single-session fault from a
  // process-wide one.
  for (const sessionId of trigger.sessionIds ?? []) lines.push(`session : ${sessionId}`)
  if (trigger.code !== undefined) lines.push(`code    : ${trigger.code}`)
  lines.push(`message : ${clip(redactSecrets(trigger.message))}`)
  return lines
}

function agentBlock(agent: AcpAgentDiagnostics): string[] {
  // `title` and `agentInfo` are user/agent-supplied free text: `validateAgentDef`
  // only requires a non-empty string, so both can carry a key or a newline.
  const title = agent.title === undefined ? undefined : clip(redactSecrets(agent.title), 120)
  const lines = [
    `### agent "${agent.id}"${title !== undefined && title !== agent.id ? ` (${title})` : ''}`,
    `  state        : ${agent.state}`,
  ]
  if (agent.agentInfo !== undefined) {
    const info = [agent.agentInfo.name, agent.agentInfo.title, agent.agentInfo.version]
      .map(part => (part === undefined ? undefined : clip(redactSecrets(part), 80)))
      .filter(part => part !== undefined && part !== '')
    if (info.length > 0) lines.push(`  version      : ${info.join(' / ')}`)
  }
  // The command line is user-authored free text: scrub it, or `--api-key=…`
  // lands in a file the user is about to paste into a public issue.
  const command = redactCommandLine(`${agent.command}${agent.args.length > 0 ? ` ${agent.args.join(' ')}` : ''}`)
  lines.push(`  command      : ${command}`)
  if (agent.cwd !== undefined) lines.push(`  cwd          : ${redactSecrets(agent.cwd)}`)
  lines.push(`  loadSession  : ${agent.loadSession === true ? 'yes' : agent.loadSession === false ? 'no' : 'unknown'}`)
  lines.push(`  silence      : ${agent.turnStallMs === 0 ? 'watchdog disabled (turnStallMs: 0)' : `${seconds(agent.turnStallMs)} (${seconds(agent.turnStallToolMs)} while a tool runs)`}`)
  if (agent.envKeys.length > 0) lines.push(`  env keys     : ${agent.envKeys.join(', ')}  (values never captured)`)
  if (agent.lastError !== undefined) lines.push(`  last error   : ${clip(redactSecrets(agent.lastError))}`)
  if (agent.stderrTail.length > 0) {
    lines.push(`  stderr (last ${String(agent.stderrTail.length)}):`)
    // An agent's stderr is the likeliest place a key leaks: SDKs echo the
    // request they failed on, headers and all.
    for (const line of agent.stderrTail) lines.push(`    | ${redactSecrets(line)}`)
  } else {
    lines.push('  stderr       : (empty)')
  }
  return lines
}

function sessionBlock(session: AcpSessionDiagnostics): string[] {
  const lines = [
    `### session ${session.sessionId}${session.title !== undefined ? ` — ${clip(redactSecrets(session.title), 120)}` : ''}`,
    `  agent        : ${session.agentId}`,
    `  lifecycle    : ${session.lifecycle}${session.running ? ', running' : ''}${session.settling ? ', settling' : ''}`,
    `  acp session  : ${session.acpSessionId}`,
  ]
  if (session.dshSessionId !== undefined) lines.push(`  chat session : ${session.dshSessionId}`)
  lines.push(`  cwd          : ${redactSecrets(session.cwd)}`)
  if (session.modelId !== undefined) lines.push(`  model        : ${session.modelId}`)
  if (session.reasoningEffort !== undefined) lines.push(`  effort       : ${session.reasoningEffort}`)
  if (session.currentModeId !== undefined) lines.push(`  mode         : ${session.currentModeId}`)
  lines.push(`  last activity: ${clock(session.lastAgentActivityAt)} — ${seconds(session.msSinceAgentActivity)} ago`)
  lines.push(`  active tools : ${session.activeToolCalls.length === 0 ? 'none' : session.activeToolCalls.join(', ')}`)
  if (session.pendingAsks !== undefined && session.pendingAsks.length > 0) {
    lines.push(`  pending asks : ${String(session.pendingAsks.length)} waiting`)
    for (const ask of session.pendingAsks) {
      const bits: string[] = [ask.kind]
      if (ask.askKind !== undefined) bits.push(`kind=${ask.askKind}`)
      if (ask.toolCallId !== undefined) bits.push(`tool=${clip(ask.toolCallId, 60)}`)
      if (ask.fieldCount !== undefined) bits.push(`fields=${String(ask.fieldCount)}`)
      if (ask.deadlineAt !== undefined) bits.push(`deadline=${clock(ask.deadlineAt)}`)
      lines.push(`    - ${ask.requestId} ${bits.join(' ')}: ${clip(redactSecrets(ask.label), 120)}`)
    }
  } else {
    lines.push('  pending asks : none')
  }
  if (session.turnSeq !== undefined) lines.push(`  turn seq     : ${String(session.turnSeq)}`)
  if (session.orphanPromptTurnSeq !== undefined) lines.push(`  orphan turn  : ${String(session.orphanPromptTurnSeq)} (force-finalized)`)
  if (session.releaseReason !== undefined) lines.push(`  release      : ${session.releaseCause ?? 'unknown'} — ${clip(redactSecrets(session.releaseReason))}`)
  lines.push(`  transcript   : ${String(session.transcriptFrames)} frame(s) held; last ${String(session.recentFrames.length)} below`)
  for (const frame of session.recentFrames) {
    const bits = [`#${String(frame.seq)}`, frame.kind]
    if (frame.toolCallId !== undefined) bits.push(`tool=${clip(frame.toolCallId, 60)}`)
    if (frame.toolStatus !== undefined) bits.push(`status=${frame.toolStatus}`)
    lines.push(`    - ${bits.join(' ')}`)
    // A tool frame's arguments are free text: an `export TOKEN=…` or a curl
    // with an Authorization header must not travel into a pasted report.
    if (frame.preview !== undefined) lines.push(`      ${redactSecrets(frame.preview)}`)
  }
  return lines
}

/**
 * Render the whole snapshot as the text a user pastes into an issue.
 *
 * Ordered by what a maintainer reads first: the failure, then the environment
 * it happened in, then the agent that owed the answer, then the session's own
 * timeline. Sections with nothing to say are omitted rather than rendered
 * empty — an "unknown" line everywhere trains people to skip the report.
 */
export function diagnosticsText(snapshot: AcpDiagnosticsSnapshot): string {
  const lines: string[] = []
  lines.push('dsh-ntr diagnostics')
  lines.push(`generated : ${clock(snapshot.at)}`)
  if (snapshot.version !== undefined) lines.push(`plugin    : v${snapshot.version}`)
  lines.push(`host      : ${snapshot.platform.platform} ${snapshot.platform.arch}, node ${snapshot.platform.node}`)
  lines.push(`tuning    : turnStallMs=${String(snapshot.tuning.turnStallMs)} turnStallToolMs=${String(snapshot.tuning.turnStallToolMs)} idleTimeoutMs=${String(snapshot.tuning.idleTimeoutMs)}`)
  lines.push('')

  if (snapshot.trigger !== undefined) {
    lines.push(...triggerBlock(snapshot.trigger))
    lines.push('')
  }

  if (snapshot.agents.length > 0) {
    lines.push('## Agents')
    for (const agent of snapshot.agents) {
      lines.push(...agentBlock(agent))
      lines.push('')
    }
  }

  if (snapshot.sessions.length > 0) {
    lines.push('## Sessions')
    for (const session of snapshot.sessions) {
      lines.push(...sessionBlock(session))
      lines.push('')
    }
  }

  if (snapshot.notes.length > 0) {
    lines.push('## Collection notes')
    for (const note of snapshot.notes) lines.push(`- ${clip(redactSecrets(note), 300)}`)
    lines.push('')
  }

  lines.push('## Next steps for the reporter')
  lines.push('- The agent\'s own log usually names the real cause; it lives outside this plugin')
  lines.push('  (e.g. OpenCode: ~/.local/share/opencode/log/ and opencode.db).')
  lines.push('- Attach this report plus that log\'s lines around the failure timestamp above.')
  lines.push('- Credential-shaped text is masked automatically, but this report still describes')
  lines.push('  YOUR machine (paths, command lines, session titles). Skim it before posting it')
  lines.push('  in a public issue.')

  return lines.join('\n')
}

/**
 * A report file name: sortable, collision-free, and safe on every filesystem.
 *
 * The ISO stamp leads so a plain name sort is a time sort — that is what
 * retention relies on. `disambiguator` exists because two sessions of the SAME
 * agent can be force-finalized inside the same millisecond (one scan tick sees
 * both), and silently overwriting the first report would lose exactly the
 * evidence one of the two users needed.
 */
export function diagnosticsFileName(at: number, trigger: AcpDiagnosticsTrigger, disambiguator?: number): string {
  const iso = new Date(at).toISOString().replace(/[:.]/g, '-')
  // 64 chars is the `AGENT_ID_PATTERN` maximum: truncating a legal id would make
  // the list badge lie and could not be reversed. The full name still stays far
  // below every filesystem's limit.
  const agent = trigger.agentId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64)
  const suffix = disambiguator === undefined || disambiguator === 0 ? '' : `-${String(disambiguator)}`
  return `${iso}-${trigger.kind}-${agent || 'agent'}${suffix}.txt`
}

/**
 * Signatures that make a report worth writing, and MUST NOT be written.
 *
 * A stalled turn, a dead process or a failed start is a defect someone will ask
 * about. A user cancel, a quota refusal or a model the agent no longer offers is
 * a normal outcome, and writing a file for each would turn the directory into
 * noise the user learns to ignore. `undefined` = not a diagnostics-worthy
 * failure.
 */
export function triggerForFailure(
  input: { agentId: string; sessionIds?: readonly string[]; message: string; code?: string },
): AcpDiagnosticsTrigger | undefined {
  const code = input.code
  // `Object.hasOwn`, not `TRIGGER_KINDS[code]`: the table is a plain object, so a
  // code of `constructor` or `__proto__` would return an inherited value and
  // produce a report with a non-string `kind` and a garbage file name.
  if (code === undefined || !Object.hasOwn(TRIGGER_KINDS, code)) return undefined
  const kind = TRIGGER_KINDS[code]
  if (kind === undefined) return undefined
  const sessionIds = input.sessionIds?.filter(id => id !== '')
  return {
    kind,
    agentId: input.agentId,
    // An empty list means "no conversation was involved" (a start that never got
    // as far as a session) and is OMITTED so it reads as the absence it is.
    ...(sessionIds === undefined || sessionIds.length === 0 ? {} : { sessionIds }),
    message: input.message,
    code,
  }
}

/**
 * The plug-in codes that name a defect, and the report kind each maps to.
 *
 * A TABLE rather than a chain of `if`s because this is the single gate the whole
 * feature rests on: adding a row is the only way to start writing reports for a
 * new failure, and a reader can see the complete policy at a glance.
 *
 * Deliberately absent: `CANCELLED` (the user asked), `RATE_LIMITED` /
 * `BILLING_ERROR` / `AUTH_ERROR` (the account, not the plugin), and every
 * `_unavailable` code (a configuration the agent chose).
 */
const TRIGGER_KINDS: Readonly<Record<string, AcpDiagnosticsTriggerKind>> = {
  INACTIVITY_TIMEOUT: 'inactivity_timeout',
  AGENT_CRASHED: 'agent_crashed',
  START_FAILED: 'start_failed',
}

/**
 * Order two report file NAMES from oldest to newest.
 *
 * ONE comparator for both retention (`pruneReports`) and the list RPC
 * (`DiagnosticsService.list`): they answer the same question — which report is
 * newer — and a disagreement between them shows an older report on top while
 * deleting a newer one.
 *
 * A plain string sort is NOT good enough, in three ways that all bite exactly
 * when a user has the one thing this directory exists to keep:
 *
 * 1. `-` is ASCII 45 and `.` is 46, so an unsuffixed `<base>.txt` sorts ABOVE
 *    its own same-millisecond sibling `<base>-1.txt`. The newest report of a
 *    burst would be listed below the oldest and pruned first.
 * 2. `-10` sorts before `-2` as text, so a burst of ten or more inverts again.
 * 3. Anything not produced by {@link diagnosticsFileName} (`notes.txt`, or an
 *    ISO-named file with a kind this plugin never writes) starts with a letter
 *    or names no known kind: a hand-made file would pin itself to the top and
 *    take a retention slot from the report the user actually needs.
 *
 * So: real reports first (by their ISO stamp, then the collision suffix read as
 * a NUMBER), then everything else by code unit. The stamp is fixed-width, so
 * comparing it as text is comparing it chronologically.
 *
 * `present` is the directory's own name set and exists for ONE ambiguity: a
 * legal agent id may itself end in `-<digits>` (`codebuddy-2`), which is
 * indistinguishable from the collision suffix of `codebuddy` on a single name.
 * A suffix is only split off when the unsuffixed sibling is actually there —
 * the same rule {@link agentIdFromReportName} applies when reading a report
 * back. Pass the WHOLE set, never `{a, b}`: a per-pair answer would make the
 * comparator non-transitive and let `Array.sort` produce a different order
 * depending on the input order.
 */
export function compareReportNames(a: string, b: string, present?: ReadonlySet<string>): number {
  const left = parseReportName(a, present)
  const right = parseReportName(b, present)
  if (left !== undefined && right !== undefined) {
    const byStamp = codeUnitOrder(left.stamp, right.stamp)
    if (byStamp !== 0) return byStamp
    if (left.collision !== right.collision) return left.collision - right.collision
    return codeUnitOrder(a, b)
  }
  // A hand-made file sorts BEFORE every real report: retention drops it first,
  // and the newest-first list therefore shows it at the bottom.
  if (left !== undefined) return 1
  if (right !== undefined) return -1
  return codeUnitOrder(a, b)
}

/** Deterministic code-unit order; `localeCompare` reorders `_` / `-` per machine locale. */
function codeUnitOrder(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * `<iso>-<kind>-<tail>[-<n>].txt`, anchored on the SAME closed kind set the
 * writer uses. Anchoring the kind is what keeps an ISO-named file with an
 * unknown kind (`…-notes.txt`) out of the real-report branch instead of
 * treating its tail as an agent id.
 */
const REPORT_ORDER_NAME = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)-(inactivity_timeout|agent_crashed|start_failed)-([^/\\]+)\.txt$/

/** A tail's collision suffix: `-<digits>` at the very end. */
const COLLISION_SUFFIX = /^(.*)-(\d+)$/

/**
 * The sort key of a name this plugin wrote, or `undefined` for a foreign file.
 *
 * The collision suffix is absent on the first report of a millisecond and counts
 * up from `-1`, which is why it compares as a number rather than as text (`-10`
 * must be NEWER than `-2`).
 *
 * The suffix is taken off ONLY when the base name has its own unsuffixed
 * sibling in the directory. Without that check `codebuddy-2`'s first report
 * (written unsuffixed) would be read as collision 2 of `codebuddy`, and the
 * write that really came second (`codebuddy-2-1.txt`) as collision 1 — the two
 * would swap and retention would delete the newer file.
 */
function parseReportName(
  name: string,
  present: ReadonlySet<string> | undefined,
): { stamp: string; collision: number } | undefined {
  const match = REPORT_ORDER_NAME.exec(name)
  if (match === null) return undefined
  const stamp = match[1]!
  const kind = match[2]!
  const tail = match[3]!
  const suffixed = COLLISION_SUFFIX.exec(tail)
  if (suffixed === null) return { stamp, collision: 0 }
  // No directory set to consult: assume the suffix is real. Callers that can
  // supply the set always should, since only the set can rule the ambiguity out.
  const base = `${stamp}-${kind}-${suffixed[1]!}.txt`
  if (present !== undefined && !present.has(base)) return { stamp, collision: 0 }
  return { stamp, collision: Number(suffixed[2]) }
}

/**
 * Keep only the newest {@link keep} reports.
 *
 * The directory is a debugging aid, not an archive: an unbounded one eventually
 * either fills a small disk or makes `diagnostics/list` too slow to answer. The
 * caller passes the names it just stat'd; ordering is {@link compareReportNames},
 * shared with the list RPC so retention drops exactly the rows shown last.
 */
export function pruneReports(files: readonly DiagnosticsReportFile[], keep: number): string[] {
  if (files.length <= keep) return []
  const present = new Set(files.map(file => file.name))
  const ordered = [...files].sort((a, b) => compareReportNames(a.name, b.name, present))
  return ordered.slice(0, ordered.length - keep).map(file => file.name)
}

