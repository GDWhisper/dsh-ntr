/** Base checkout entry: the same fixture against the pre-change components. */
import {
  AcpComposerAgentTag, AcpSessionControls, AcpSessionMenu,
} from '../../src/client/session-controls.tsx'
import { AcpComposerMode } from '../../src/client/composer-mode.tsx'
import { mountFixture } from './fixture-shared.tsx'

mountFixture({
  Controls: AcpSessionControls,
  Tag: AcpComposerAgentTag,
  Menu: AcpSessionMenu,
  Mode: AcpComposerMode,
}, false)
