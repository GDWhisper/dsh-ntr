/**
 * Isolated loopback HTTP MCP server dedicated exclusively to the personal
 * assistant's `{ kind: 'assistant' }` process scope.
 *
 * Reuses `InteropMcpHttpServer` (127.0.0.1:0, POST /mcp, bearer auth,
 * 401 non-loopback/invalid token) and registers itself via `setAssistantMcpSeam`
 * so `prepareRootInteropMcp` injects `dsh-assistant` ONLY into the assistant
 * scope — never into shared `{ kind: 'agent' }` processes.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  ASSISTANT_ACP_INSTRUCTIONS,
  ASSISTANT_TOOL_SCHEMAS,
  buildAssistantToolSchemas,
  executeAssistantTool,
  type AssistantToolDeps,
  type AssistantToolSessionObservationLike,
} from './assistant-tools.ts'
import {
  InteropMcpHttpServer,
  type InteropMcpHttpHandler,
  type InteropMcpToolResult,
} from './interop-mcp-http.ts'
import { clearAssistantMcpSeam, DSH_ASSISTANT_MCP_NAME, setAssistantMcpSeam, type AssistantMcpSeam } from './mcp.ts'
import { PLUGIN_VERSION } from './identity.ts'

export type AssistantMcpSessionObservationLike = AssistantToolSessionObservationLike
export type AssistantMcpDeps = AssistantToolDeps

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

export const ASSISTANT_MCP_TOOLS: readonly Record<string, unknown>[] = ASSISTANT_TOOL_SCHEMAS.map(tool => ({
  name: tool.name,
  description: tool.description,
  inputSchema: tool.inputSchema,
}))

export interface AssistantMcpRuntime {
  readonly server: InteropMcpHttpServer
  authenticateToken(rawToken: string): boolean
  revokeAgent(agentId: string): void
  revokeAll(): void
  dispose(): void
}

export function createAssistantMcpRuntime(deps: AssistantMcpDeps): AssistantMcpRuntime {
  const tokensByAgent = new Map<string, string>()
  const activeHashes = new Set<string>()
  let disposed = false

  const revokeAgent = (agentId: string): void => {
    const existing = tokensByAgent.get(agentId)
    if (existing !== undefined) {
      activeHashes.delete(existing)
      tokensByAgent.delete(agentId)
    }
  }

  const revokeAll = (): void => {
    tokensByAgent.clear()
    activeHashes.clear()
  }

  const issueToken = (agentId: string): { token: string; tokenHash: string } | undefined => {
    if (disposed) return undefined
    // At most one live token per agent id for the assistant scope.
    revokeAgent(agentId)
    const token = randomBytes(32).toString('hex')
    const tokenHash = sha256Hex(token)
    tokensByAgent.set(agentId, tokenHash)
    activeHashes.add(tokenHash)
    return { token, tokenHash }
  }

  const authenticateToken = (rawToken: string): boolean => {
    if (rawToken === '') return false
    const candidate = Buffer.from(sha256Hex(rawToken), 'hex')
    for (const storedHex of activeHashes) {
      const stored = Buffer.from(storedHex, 'hex')
      if (stored.length === candidate.length && timingSafeEqual(stored, candidate)) return true
    }
    return false
  }

  const handler: InteropMcpHttpHandler = {
    serverInfo: { name: DSH_ASSISTANT_MCP_NAME, version: PLUGIN_VERSION || '0.0.0' },
    instructions: ASSISTANT_ACP_INSTRUCTIONS,
    authenticateToken,
    listTools: () => (
      deps.getDispatchRoster === undefined
        ? ASSISTANT_MCP_TOOLS
        : buildAssistantToolSchemas(deps.getDispatchRoster()).map(tool => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          }))
    ),
    callTool: async (_rawToken, params, signal): Promise<InteropMcpToolResult> => {
      const result = await executeAssistantTool(deps, params.name, params.arguments, signal)
      return {
        content: [{ type: 'text', text: result.text }],
        ...(result.isError ? { isError: true } : {}),
      }
    },
  }

  const server = new InteropMcpHttpServer(handler)
  const seam: AssistantMcpSeam = {
    ensureUrl: async () => (disposed ? undefined : (await server.ensureStarted()).url),
    issueToken,
    revokeAgent,
  }
  setAssistantMcpSeam(seam)

  return {
    server,
    authenticateToken,
    revokeAgent,
    revokeAll,
    dispose: () => {
      disposed = true
      clearAssistantMcpSeam(seam)
      revokeAll()
      void server.stop().catch(() => {})
    },
  }
}
