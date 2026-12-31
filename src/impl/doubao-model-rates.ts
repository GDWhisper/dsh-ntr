/**
 * Pure helpers for Doubao's per-model billing-rate tags.
 *
 * The Doubao model menu (the office / work-task mode list) attaches a display
 * tag to each model row — `0.47x`, `限时优惠 0.01x`, `新上线 0.08x`, `小额免费` —
 * inside the item's `tag_list`. That is the only per-model "quota" figure the
 * product exposes (a billing multiplier, not a per-model remaining balance);
 * this module reads it out of the `action_bar_v3/brief_list` answer.
 *
 * Pure helpers only: no Node APIs, no I/O, no credentials.
 */

type Rec = Record<string, unknown>

function record(value: unknown): Rec | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Rec
    : undefined
}

function nonEmpty(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function listOf(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined
}

/** Cap on one tag's own text and on the joined label stored for one model. */
export const DOUBAO_MODEL_RATE_TAG_MAX_CHARS = 40
export const DOUBAO_MODEL_RATE_LABEL_MAX_CHARS = 64
export const DOUBAO_MODEL_RATES_MAX_MODELS = 200

/**
 * One model row's `tag_list` → the display suffix (`0.47x` /
 * `限时优惠 0.01x` / `小额免费`). Accepts both plain strings and `{ text }`
 * objects; blank entries are skipped, several tags join with ` · `.
 */
export function doubaoModelRateText(tags: unknown): string | undefined {
  if (!Array.isArray(tags)) return undefined
  const parts: string[] = []
  for (const raw of tags) {
    const text = nonEmpty(typeof raw === 'string' ? raw : record(raw)?.text)
    if (text === undefined) continue
    const clipped = text.length > DOUBAO_MODEL_RATE_TAG_MAX_CHARS ? text.slice(0, DOUBAO_MODEL_RATE_TAG_MAX_CHARS) : text
    if (!parts.includes(clipped)) parts.push(clipped)
  }
  if (parts.length === 0) return undefined
  const label = parts.join(' · ')
  return label.length > DOUBAO_MODEL_RATE_LABEL_MAX_CHARS
    ? label.slice(0, DOUBAO_MODEL_RATE_LABEL_MAX_CHARS)
    : label
}

/** One `model_item_key → rate text` pass over a model list's `item_list`. */
function collectModelRates(items: readonly unknown[] | undefined, out: Record<string, string>): void {
  if (items === undefined) return
  for (const raw of items) {
    if (Object.keys(out).length >= DOUBAO_MODEL_RATES_MAX_MODELS) return
    const item = record(raw)
    if (item === undefined) continue
    const key = nonEmpty(item.model_item_key) ?? nonEmpty(item.model_key) ?? nonEmpty(item.item_id) ?? nonEmpty(item.id)
    // Plain-object prototype keys can never be model values; skipping them
    // also keeps `out[key]` a safe own-property write.
    if (key === undefined || key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    if (Object.hasOwn(out, key)) continue
    const text = doubaoModelRateText(item.tag_list)
    if (text !== undefined) out[key] = text
  }
}

/**
 * Pull the Doubao model-rate table out of the `brief_list` answer (or any
 * shape carrying the same `entry_list`).
 *
 * The real menu rides the `action_type === 11` entry's
 * `active_switch_conf.menu_conf_v2`: `mode_list.item_list[]` carries one mode
 * each (`default_conversation_mode` `office` = the work-task models the CLI
 * offers, `chat` = the two chat models), and its own `model_list.item_list` is
 * the model rows. ONLY the office mode is read when it exists — the flat
 * `model_list` additionally holds the chat rows, whose tags are not rates
 * (`即将升级到工作模式`), so the fallback skips `chat` modes too; the legacy
 * `menu_conf.item_list` and the flat list are last-resort fallbacks for shapes
 * without an office mode at all.
 */
export function parseDoubaoModelRates(payload: unknown): Record<string, string> {
  const root = record(payload) ?? {}
  const data = record(root.data) ?? root
  const entries = listOf(data.entry_list) ?? listOf(record(data.data)?.entry_list) ?? []
  const out: Record<string, string> = {}
  for (const rawEntry of entries) {
    const entry = record(rawEntry)
    const conf = record(entry?.active_switch_conf)
    if (conf === undefined) continue
    const v2 = record(conf.menu_conf_v2)
    if (v2 !== undefined) {
      const before = Object.keys(out).length
      const modes = listOf(record(v2.mode_list)?.item_list) ?? []
      const office: unknown[] = []
      const rest: unknown[] = []
      for (const mode of modes) {
        const m = record(mode)
        if (m === undefined) continue
        if (m.default_conversation_mode === 'office') office.push(m)
        else if (m.default_conversation_mode !== 'chat') rest.push(m)
      }
      for (const mode of office.length > 0 ? office : rest) {
        collectModelRates(listOf(record(record(mode)?.model_list)?.item_list), out)
      }
      if (Object.keys(out).length === before) {
        collectModelRates(listOf(record(v2.model_list)?.item_list), out)
      }
      if (Object.keys(out).length !== before) continue
    }
    collectModelRates(listOf(record(conf.menu_conf)?.item_list), out)
  }
  return out
}

/**
 * The CLI device id printed by `doubao auth status` (`设备 ID：…`, or an
 * English `Device ID:` line). This is the identity the CLI-shaped model-menu
 * read must carry — a plain web-session id gets no model menu at all.
 */
export function parseDoubaoDeviceId(text: string): string | undefined {
  const match = /(?:设备\s*ID|Device\s*ID)\s*[：:]\s*([0-9A-Za-z_-]+)/i.exec(String(text ?? ''))
  return match?.[1] === undefined || match[1] === '' ? undefined : match[1]
}
