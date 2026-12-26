/**
 * Test-only jsdom speedup: prevent jsdom from parsing and re-matching our two
 * large runtime `<style>` sheets (`src/client/panel/styles.ts` ~83 KiB and
 * `src/client/acp-style.ts` ~60 KiB) on every `getComputedStyle` call.
 *
 * jsdom has no selector cache, so every Testing Library `*ByRole(..., { name })`
 * lookup evaluates hundreds of CSS rules against every node in the candidate
 * subtree. Marking only those two runtime `<style>` nodes `type="text/plain"`
 * skips jsdom CSSOM parsing while leaving `document.head.querySelectorAll("style")`,
 * `style.textContent`, `data-dsh-ntr-style`, and `isConnected` completely
 * untouched so stylesheet-hygiene and token assertions run verbatim — and
 * arbitrary test fixture `<style>` nodes are never altered.
 */

function isLargePluginRuntimeStyle(node: HTMLStyleElement): boolean {
  if (node.getAttribute('data-dsh-ntr-style') === 'panel') return true
  const text = node.textContent
  if (text === null || text.length < 20_000) return false
  return text.includes('.ntr-acp-dialog-mask') || text.includes('.dwa-root')
}

if (typeof document !== 'undefined' && typeof HTMLStyleElement !== 'undefined') {
  const rawAppendChild = Node.prototype.appendChild
  const rawInsertBefore = Node.prototype.insertBefore

  const markInertIfPluginRuntime = (node: Node): void => {
    if (!(node instanceof HTMLStyleElement)) return
    if (node.hasAttribute('type')) return
    if (isLargePluginRuntimeStyle(node)) {
      node.setAttribute('type', 'text/plain')
    }
  }

  Node.prototype.appendChild = function appendChild<T extends Node>(this: Node, child: T): T {
    markInertIfPluginRuntime(child)
    return rawAppendChild.call(this, child) as T
  }

  Node.prototype.insertBefore = function insertBefore<T extends Node>(
    this: Node,
    child: T,
    reference: Node | null,
  ): T {
    markInertIfPluginRuntime(child)
    return rawInsertBefore.call(this, child, reference) as T
  }
}
