/**
 * Which generation of the host's `ctx.tools` plane a tools service belongs to.
 *
 * DSH 0.3.0 deleted `tools.resolve()` and the step-time `{ when }` registration
 * option, replacing them with root registries: `tools.include()`,
 * `AgentToolRegistry`, and `ToolStep.capture()` freezing each step's
 * declarations. DSH 0.2.2 has `resolve` and no `include`. The plugin keeps both
 * tracks, so every tools-plane decision is a structural probe — never a version
 * check — and lives here so the registrations and the force mask agree.
 */

/** The two members that tell the planes apart. */
interface ToolsPlaneFace {
  resolve?: unknown
  include?: unknown
}

/**
 * Whether this tools service is the 0.3.0 registry/pipeline plane, where
 * `{ when }` is silently ignored, `tools.get()` / `getAll()` answer through the
 * selected root (and throw `ToolRegistryUnavailableError` until one is
 * selected), and `restrict({ deny })` accepts names nothing offers yet.
 * @param tools - whatever `ctx.get('tools')` (or an agent's scoped `ctx.tools`) returned.
 * @returns whether the service exposes `include` and not `resolve`.
 */
export function isRegistryToolsPlane(tools: unknown): boolean {
  if (tools === null || typeof tools !== 'object') return false
  const face = tools as ToolsPlaneFace
  return typeof face.include === 'function' && typeof face.resolve !== 'function'
}
