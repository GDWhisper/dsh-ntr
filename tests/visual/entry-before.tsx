/** Base checkout entry: the same fixture against the pre-change components. */
// `AcpSessionMenu` moved to `session-menu.tsx` together with the native
// selector rework, so the base tree needs the new module path: the base commit
// is any PR's main tip, which already contains that rework.
import { AcpComposerAgentTag, AcpSessionControls } from '../../src/client/session-controls.tsx'
import { AcpSessionMenu } from '../../src/client/session-menu.tsx'
import { AcpComposerMode } from '../../src/client/composer-mode.tsx'
import { mountFixture } from './fixture-shared.tsx'

mountFixture({
  Controls: AcpSessionControls,
  Tag: AcpComposerAgentTag,
  Menu: AcpSessionMenu,
  Mode: AcpComposerMode,
}, false)
