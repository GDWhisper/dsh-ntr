/**
 * `dsh-ntr/agent-default-model` — the ONE-`if` guard on the host's
 * deployment-wide default model.
 *
 * WHY A SEPARATE ROW: an ACP model picked through the host's own
 * `session/select-model` RPC reaches `ctx.agentDefaultModel.saveSelection()`
 * like any other pick, and that write is PROCESS-WIDE and mode-blind — one
 * native selection of an ACP row would retarget the default model of every new
 * conversation of every mode. That is the first of the three regressions that
 * retired the old "ACP as a DSH LLM provider" axis (docs/acp-convergence.md
 * §1.1), and the reason this plugin has never written a native route itself.
 *
 * WHY IT WRAPS INSTEAD OF REPLACING: the service that owns the default
 * (`@deepseek-ai/dsh-agent-default-model`, class `AgentDefaultModelConfig`) is
 * a workspace-internal host package that is not a dependency of this one, so it
 * cannot be imported, subclassed or composed — and a reimplementation would have
 * to reproduce its `Volatile` config references exactly to keep the host's
 * hot-swap (a plain reimplementation restarts the row on every save, which
 * bounces every dependent, `SessionController` among them). Wrapping the live
 * instance instead is the smallest possible change: the host's own object keeps
 * `currentSelection()` and the whole save path, and this row adds exactly one
 * branch.
 *
 * WHAT IT DOES NOT TOUCH: `currentSelection()` is the host's own function, every
 * non-`acp` provider saves exactly as before, and the session's own route (which
 * `selectModel` writes before this) is none of this row's business. The row also
 * declares no `Config`, so it never appears in the host's configuration editor
 * and its config can never change under it.
 *
 * FAIL-OPEN BY CONSTRUCTION: the row only loads once `agentDefaultModel` is
 * provided. A host without that plugin — or a future host that reshapes the
 * service — simply never runs this row, and the default model behaves exactly as
 * the host ships it. Nothing here can fail a host boot.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'

export const name = 'dsh-ntr-agent-default-model'

// Only ever starts once the host's own default-model service is up, and re-runs
// when that service is replaced (a hot reload, a config remount) so the guard
// follows the instance rather than being orphaned on the disposed one.
export const inject = ['agentDefaultModel']

/**
 * The provider id every ACP route is written under — the literal
 * `registerAdapter(['acp'], adapter)` in `src/index.ts`. Judging on the PROVIDER
 * rather than on an agent-id list is what keeps the check minimal: every ACP
 * call this plugin makes carries it, so there is no roster to keep in step and
 * nothing to miss.
 */
const ACP_PROVIDER = 'acp'

/** Marks the underlying service instance this row already wrapped. */
const GUARDED = Symbol.for('dsh-ntr.agent-default-model.guarded')

/** Cordis's symbol for unwrapping a traceable service proxy to its raw instance. */
const CORDIS_ORIGINAL = Symbol.for('cordis.original')

/**
 * The member this row wraps on the host service. Structural on purpose: the
 * host's `Context` augmentation for `agentDefaultModel` lives in a package this
 * one does not depend on, and the runtime shape is all that matters here.
 */
interface AgentDefaultModelLike {
  saveSelection(next: ModelSelection): Promise<void>
}

/** Unwrap a Cordis traceable proxy so wrapping preserves the caller's `this` shadow. */
function unwrapService(service: unknown): Record<string | symbol, unknown> | undefined {
  if (service === null || typeof service !== 'object') return undefined
  const raw = (service as Record<symbol, unknown>)[CORDIS_ORIGINAL]
  return (raw !== null && typeof raw === 'object' ? raw : service) as Record<string | symbol, unknown>
}

export function apply(ctx: Context): void {
  // `inject` guarantees the service, but a host that provides something else
  // under the name must not turn this row into a boot failure.
  const service = (ctx as unknown as { agentDefaultModel?: AgentDefaultModelLike }).agentDefaultModel
  const target = unwrapService(service)
  if (target === undefined || typeof service?.saveSelection !== 'function') return
  if (target[GUARDED] === true) return

  const ownDesc = Object.getOwnPropertyDescriptor(target, 'saveSelection')
  if (ownDesc !== undefined && !('value' in ownDesc)) return
  const original = ownDesc?.value ?? target.saveSelection
  if (typeof original !== 'function') return

  // Install inside `ctx.effect` so disabling/uninstalling or HMR reloads
  // restore the original descriptor and clear `GUARDED` cleanly, instead of
  // leaving a stale wrapper pinned to the live host service.
  const install = (): (() => void) => {
    if (target[GUARDED] === true) return () => {}
    target[GUARDED] = true

    // Regular function (NOT arrow, NOT `.bind(service)`): when another plugin
    // calls `ctx.agentDefaultModel.saveSelection()`, Cordis passes that caller's
    // own `shadow` as `this`, and `Reflect.apply` forwards it untouched to the
    // host implementation instead of shadowing `this.ctx` with this guard's ctx.
    const wrapped = async function (this: unknown, next: ModelSelection): Promise<void> {
      // THE WHOLE GUARD. An ACP selection is not a deployment default: it names
      // one agent of one conversation, and the deployment default is read by
      // every entry point that creates an agent without an explicit model. Writing
      // it would make "I picked an ACP model once" silently retarget standard-mode
      // conversations forever. Returning a resolved promise (rather than throwing)
      // matches the host's own no-op shape for a deployment without a config
      // editor, so the caller's `void …catch()` sees nothing unusual.
      if (next?.provider === ACP_PROVIDER) return
      return Reflect.apply(original as (next: ModelSelection) => Promise<void>, this, [next])
    }
    target.saveSelection = wrapped

    return () => {
      if (target.saveSelection === wrapped) {
        if (ownDesc !== undefined) Object.defineProperty(target, 'saveSelection', ownDesc)
        else delete target.saveSelection
      }
      delete target[GUARDED]
    }
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(install, 'dsh-ntr: agent-default-model guard')
  } else {
    install()
  }
}
