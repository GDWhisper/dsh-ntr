/** Head checkout entry: imports THIS revision's real composer components. */
import { AcpComposerAgentTag, AcpSessionControls } from '../../src/client/session-controls.tsx'
import { AcpSessionMenu } from '../../src/client/session-menu.tsx'
import { AcpComposerMode } from '../../src/client/composer-mode.tsx'
import { mountFixture } from './fixture-shared.tsx'

mountFixture({
  Controls: AcpSessionControls,
  Tag: AcpComposerAgentTag,
  Menu: AcpSessionMenu,
  Mode: AcpComposerMode,
}, true)
