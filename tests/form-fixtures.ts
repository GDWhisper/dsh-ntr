// Shared factories for the settings-form specs: a fresh object on every call,
// so no test shares mutable state with another.
import type { AcpAgentDef, DetectedAgentInfo } from '../src/protocol.ts'

export function detected(config: AcpAgentDef | undefined): DetectedAgentInfo {
  return {
    id: 'pi',
    name: 'pi',
    detected: true,
    defaultCommand: 'pi-acp',
    defaultArgs: [],
    currentConfig: config,
  }
}

export function configWith(extra: Partial<AcpAgentDef> = {}): AcpAgentDef {
  return { id: 'pi', title: 'pi', command: 'pi-acp', args: [], env: {}, allowedCwdRoots: [], ...extra }
}
