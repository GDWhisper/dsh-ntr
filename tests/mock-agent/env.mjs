/**
 * The mock agent's environment knobs and the catalog it publishes.
 *
 * Every knob is opt-in and DEFAULT OFF: an unset variable must leave the mock
 * byte-identical for every test that does not set it. They live outside
 * `mock-agent.mjs` so the entry file keeps the handlers and the scripted
 * scenarios readable (file-size ratchet).
 */
/**
 * MOCK_SINGLE_SESSION=1: the CodeBuddy connection shape — one live session per
 * connection. Every `session/new` / `session/load` on this connection evicts
 * whatever it was serving before, and a prompt on an evicted session is refused
 * (never executed). Existing markers are untouched: the knob is opt-in.
 */
export const SINGLE_SESSION = process.env.MOCK_SINGLE_SESSION === '1'
/**
 * MOCK_LOAD_DELAY_MS=<ms>: `session/load` answers only after this pause (the
 * replay updates still go out first). A test uses it to hold the recovery
 * open and inject a second caller while the record is owned by nobody but the
 * request itself. Default 0 keeps every other test byte-identical.
 */
export const LOAD_DELAY_MS = Number(process.env.MOCK_LOAD_DELAY_MS ?? '0')
/**
 * MOCK_LOAD_REPLAY_DISPATCH: `session/load` also replays a HISTORICAL detached
 * dispatch in the exact shape captured from CodeBuddy: the call's first
 * `tool_call` (pending, identity meta, `isBackground: false`) followed by a
 * `tool_call_update` (in_progress) — NEVER a terminal frame, so a client that
 * cannot tell replay from live dispatch resurrects a finished worker as
 * running — then the drain's `unsolicitedTurn` announcement and report prose.
 * `1` carries the agent's history marker
 * (`_meta["codebuddy.ai"] = { mode: "history", offset }`); `bare` omits it, so
 * only the in-flight load window can identify the replay. Unset keeps every
 * other test byte-identical.
 */
export const LOAD_REPLAY_DISPATCH = process.env.MOCK_LOAD_REPLAY_DISPATCH
/**
 * MOCK_CANCEL_ANSWER_DELAY_MS=<ms>: "SLOW" acknowledges `session/cancel` and
 * answers `cancelled` only after this pause. A test uses it to keep the prompt
 * RESPONSE outstanding while the client closes and tries to prune the holder:
 * the delay is deterministic, so "the request is still in flight when the
 * prune runs" is a fact, not a race won by luck. Default 0 keeps every other
 * test byte-identical.
 */
export const CANCEL_ANSWER_DELAY_MS = Number(process.env.MOCK_CANCEL_ANSWER_DELAY_MS ?? '0')
// The model a fresh session starts on (tests may pin one via MOCK_MODEL).
export const DEFAULT_MODEL = process.env.MOCK_MODEL ?? 'mock-model-a'
// Test knob: reproduce Qoder CN's payload from issue #8, where the only
// thought control is `reasoning_effort` tagged `category: 'model'`.
export const QODER_MODEL_CATEGORY = process.env.MOCK_QODER_MODEL_CATEGORY === '1'
// Test knob: the mock's `mock-model-plain` (the variant-less model that
// publishes no thought_level) is also selectable from the model list.
export const PLAIN_MODEL_CHOICE = process.env.MOCK_PLAIN_MODEL_CHOICE === '1'
export const MODEL_THOUGHT_SETS = process.env.MOCK_MODEL_THOUGHT_SETS === '1' // per-model vocabulary: a high, b off/high/max, plain none; rationale + why opt-in: tests/bridge/chat-picks.spec.ts
/**
 * Test knob: reproduce CodeBuddy's per-model EXTRA-axis shape (its
 * `context_window` disappears on some models). When on, the `temp` select is
 * published only while the session sits on the default model: on
 * `mock-model-b` the axis is gone, and a `temp` write is rejected there with
 * the real agent's message (`Allowed: <none>`) — while the agent-level catalog
 * union keeps advertising `temp`, which is exactly the stale shape the live
 * truth must outrank (`setChatSessionConfig`, `advancedOptions`).
 */
export const EXTRAS_BY_MODEL = process.env.MOCK_EXTRAS_BY_MODEL === '1'
/**
 * Test knob: comma-separated `configId=value` pairs the agent rejects in
 * `session/set_config_option` even though it advertises the option — the
 * write-time refusal a caller can only learn from the failed request.
 */
export const REJECT_CONFIG = new Set(
  (process.env.MOCK_REJECT_CONFIG ?? '').split(',').map(part => part.trim()).filter(part => part !== ''),
)
// Test knob: publish the mode as a `category: 'mode'` select too (codebuddy /
// opencode shape), so the agent-level catalog can carry a mode value that a
// NEW conversation's `session/new` does not start on.
export const MODE_OPTION = process.env.MOCK_MODE_OPTION === '1'
// Test knob: the FIRST session this process opens starts in this mode; later
// ones start on 'default'. That is the "catalog remembers another session's
// mode" shape a fresh conversation must not silently lose.
export const FIRST_MODE = process.env.MOCK_FIRST_MODE
/**
 * MOCK_LONG_TOOL_TITLE=1: reproduce codebuddy's shape where the whole pwsh
 * command rides in the `title` (docs/acp-convergence.md 1.5) and the title is
 * rewritten mid-call. Opt-in on purpose: DEFAULT OFF keeps every other prompt
 * byte-identical, including the exact `MOCK: echo ...` assertion. A DISTINCT
 * call id keeps this card separate from the shared `call_1` of other turns.
 */
export const LONG_TOOL_TITLE = process.env.MOCK_LONG_TOOL_TITLE === '1'
export const LONG_TITLE_CALL_ID = 'long_title_call'
export const LONG_TITLE_COMMAND = 'pwsh -NoProfile -Command "Get-ChildItem C:/repo -Recurse | Select-String MOCK_LONG_TITLE_MARKER | Format-Table"'
export const MAIN_CALL_ID = LONG_TOOL_TITLE ? LONG_TITLE_CALL_ID : 'call_1'
export const MAIN_TITLE = LONG_TOOL_TITLE ? LONG_TITLE_COMMAND : 'mock tool'
export function mockConfigOptions(state = { temp: 'mid', model: DEFAULT_MODEL, effort: 'high' }) {
  return [
    {
      configId: 'model',
      name: 'Model',
      type: 'select',
      category: 'model',
      currentValue: state.model,
      options: [
        { value: 'mock-model-a', name: 'Mock Model A' },
        { value: 'mock-model-b', name: 'Mock Model B', description: 'The stronger mock model' },
        ...(PLAIN_MODEL_CHOICE ? [{ value: 'mock-model-plain', name: 'Mock Model Plain' }] : []),
      ],
    },
    // `mock-model-plain` stands for a model with NO variants: like opencode's
    // `effort` option, a thought_level is published only for models that have
    // one — switching the model is what reveals it.
    ...(state.model === 'mock-model-plain' ? [] : QODER_MODEL_CATEGORY ? [{
      configId: 'reasoning_effort',
      name: 'Reasoning Effort',
      type: 'select',
      category: 'model',
      currentValue: state.effort,
      options: [
        { value: 'xhigh', name: 'Extra High' },
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'none', name: 'None' },
      ],
    }] : [{
      configId: 'thought',
      name: 'Thought Level',
      type: 'select',
      category: 'thought_level',
      currentValue: state.effort,
      options: MODEL_THOUGHT_SETS
        ? (state.model === 'mock-model-b' ? [{ value: 'off', name: 'Off' }, { value: 'high', name: 'High' }, { value: 'max', name: 'Max' }] : [{ value: 'high', name: 'High' }])
        : [{ value: 'off', name: 'Off' }, { value: 'high', name: 'High' }],
    }]),
    // Under MOCK_EXTRAS_BY_MODEL the axis belongs to the default model only
    // (CodeBuddy's `context_window` shape): on `mock-model-b` it is gone.
    ...(EXTRAS_BY_MODEL && state.model === 'mock-model-b' ? [] : [{
      configId: 'temp',
      name: 'Temperature',
      type: 'select',
      currentValue: state.temp,
      options: [
        { value: 'low', name: 'low' },
        { value: 'mid', name: 'mid' },
        { value: 'high', name: 'high' },
      ],
    }]),
    // Only when the knob is on: the mock otherwise mirrors an agent whose modes
    // exist ONLY in `session/new`'s `modes` field.
    ...(MODE_OPTION ? [{
      configId: 'mode',
      name: 'Mode',
      type: 'select',
      category: 'mode',
      currentValue: state.modeId ?? 'default',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'strict', name: 'Strict' },
      ],
    }] : []),
    // A boolean toggle (ACP `type: 'boolean'`, no choices). The composer
    // renders it as a checkbox; the host must send it back as
    // `type: 'boolean'` with a real boolean value.
    {
      configId: 'stream',
      name: 'Stream Mode',
      type: 'boolean',
      currentValue: state.stream === true,
    },
  ]
}
