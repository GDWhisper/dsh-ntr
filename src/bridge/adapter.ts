import { rewriteStreamFileLinks } from '../impl.ts'
import type {
  GenerateOptions,
  LlmAdapterLike,
  LlmImageRequestInput,
  LlmImageRequestTarget,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  StreamChunk,
} from '../protocol.ts'
import type { BridgeManager } from './manager.ts'

export class AcpLlmAdapter implements LlmAdapterLike {
  constructor(private readonly manager: BridgeManager) {}

  /**
   * DSH's native model selector brands this route by `name`, not by `id`: the
   * `acp` id is a routing literal (guards, the default-model veto and every
   * `provider === 'acp'` check key on it) and must not move, so the NTR label
   * the user sees in the selector lives here and only here.
   */
  providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: 'NTR' }
  }

  providerRetryPolicy(_provider: string): undefined {
    return undefined
  }

  imageRequestPricing(_provider: string, _model: string): undefined {
    return undefined
  }

  /** Matches `LlmAdapter.imageRequestTarget` (the host runtime calls it with no fallback). */
  imageRequestTarget(_provider: string, _model: string, image: LlmImageRequestInput): LlmImageRequestTarget {
    return { width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes }
  }

  /**
   * The `acp` entries DSH's own model catalog advertises: the models of the
   * agents that opted into `nativeVisible`, filtered by each one's
   * `exposedModels`. Agents that did not opt in contribute NOTHING, which is the
   * behaviour this list had for every agent before the opt-in existed.
   *
   * WHY IT IS NOT EVERYTHING: `buildModelCatalog(ctx)` is per request, not per
   * session — it takes no session id — so anything listed here is listed in
   * EVERY conversation's native selector, including the ones with no ACP agent
   * behind them. The catalog is advisory by the host's own contract ("catalog
   * membership remains advisory and does not control request routing"), and
   * route liveness is judged by registration, so listing decides exactly two
   * things: whether the host's `session/select-model` catalog gate accepts the
   * pick, and whether other plugins (a fully custom mobile UI among them) can
   * see the rows at all. Routing (`resolveModel` / `prepareCall`) is untouched.
   *
   * WHY IT WALKS `agent/catalog` INSTEAD OF A SECOND ROSTER READ: the per-agent
   * view the plugin's own seats read already carries the `exposedModels` filter
   * and the `agentId@choice` id shape, so the only thing this list adds is the
   * opt-in (`AgentCatalogResult.nativeVisible`) and the provider tag. Reading it
   * through the manager's existing entry points keeps the two surfaces from
   * disagreeing about which of an agent's models are offered, and keeps the
   * manager — a facade already at its line budget — from growing a second
   * catalog delegate.
   */
  async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const out: LlmModelInfo[] = []
    for (const view of this.manager.agentViews()) {
      const catalog = this.manager.agentCatalog(view.id)
      if (catalog.nativeVisible !== true) continue
      for (const variant of catalog.variants) {
        out.push({
          provider,
          id: variant.id,
          // `<agent> · <model>`: the host groups these under one `acp` provider,
          // so two agents publishing the same value would be indistinguishable
          // by name alone. Same convention as the seats' base entry.
          name: `${catalog.title} · ${variant.name}`,
          ...(variant.description === undefined ? {} : { description: variant.description }),
        })
      }
    }
    return out
  }

  async resolveModel(provider: string, model: string, _signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    return this.manager.resolveAdapterModel(provider, model)
  }

  async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const resolved = await this.resolveModel(provider, model, signal)
    const preparedDefaultEffort = resolved.reasoning?.defaultEffort ?? null
    return {
      model: resolved,
      stream: (options: GenerateOptions) => this.stream(options, preparedDefaultEffort),
    }
  }

  stream(options: GenerateOptions, preparedDefaultEffort?: string | null): AsyncIterable<StreamChunk> {
    const raw = this.manager.streamPrompt(options, preparedDefaultEffort)
    return options.purpose === undefined ? rewriteStreamFileLinks(raw) : raw
  }
}
