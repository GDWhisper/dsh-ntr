/**
 * Before/after screenshots of the REAL composer components (GitHub Actions only).
 *
 * Both trees are bundled with the same fixture (`fixture-shared.tsx`): the base
 * checkout supplies the old components, the head checkout the new ones. The
 * fake store feeds identical per-agent data to both, so every pair differs only
 * by the code under review. The job also keeps the issue #42 acceptance check:
 * at 320/360 the send button must stay inside the card and remain hittable.
 *
 * Usage:
 *   node tests/visual/capture.mjs --base <dir> --head . --out artifacts/composer
 */
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import process from 'node:process'
import { chromium } from 'playwright'

const THEMES = ['light', 'dark']
const VARIANTS = ['claude', 'codex', 'gemini', 'codebuddy', 'pi', 'agy', 'long', 'locked', 'empty', 'unloaded']
const PANES = ['model', 'effort', 'agent', 'advanced']
const NARROW_WIDTHS = [320, 360]
const FIXTURE_FILES = ['fixture-shared.tsx', 'entry-before.tsx', 'entry-head.tsx', 'primitives-visual.tsx', 'build.mjs']

function options(argv) {
  const parsed = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) continue
    const [name, inline] = token.slice(2).split('=', 2)
    parsed[name] = inline ?? argv[index + 1]
    if (inline === undefined) index += 1
  }
  return parsed
}

const args = options(process.argv.slice(2))
if (args.base === undefined || args.head === undefined || args.out === undefined) {
  process.stderr.write('usage: node tests/visual/capture.mjs --base <dir> --head <dir> --out <dir>\n')
  process.exit(2)
}
const base = resolve(args.base)
const head = resolve(args.head)
const out = resolve(args.out)
const shots = resolve(out, 'shots')
const bundles = resolve(tmpdir(), `dsh-ntr-visual-${process.pid}`)
await rm(out, { recursive: true, force: true })
await mkdir(shots, { recursive: true })
await mkdir(resolve(out, 'compare'), { recursive: true })
await mkdir(bundles, { recursive: true })

// 1. Put the same fixture into the base checkout and bundle both trees.
await mkdir(resolve(base, 'tests/visual'), { recursive: true })
for (const file of FIXTURE_FILES) {
  await copyFile(resolve(head, 'tests/visual', file), resolve(base, 'tests/visual', file))
}
for (const [side, entry] of [['before', 'tests/visual/entry-before.tsx'], ['after', 'tests/visual/entry-head.tsx']]) {
  execFileSync(process.execPath, [
    resolve(head, 'tests/visual/build.mjs'),
    '--checkout', side === 'before' ? base : head,
    '--entry', entry,
    '--out', resolve(bundles, `${side}.js`),
    '--head', head,
  ], { stdio: 'inherit' })
}

const pageHtml = (side) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>dsh-ntr ${side}</title></head><body><div id="root"></div>
<script src="/bundle/${side}.js"></script></body></html>`

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  const send = (body, type) => { response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); response.end(body) }
  if (url.pathname === '/bundle/before.js' || url.pathname === '/bundle/after.js') {
    const side = basename(url.pathname, '.js')
    return readFile(resolve(bundles, `${side}.js`)).then(body => send(body, 'text/javascript; charset=utf-8'))
  }
  if (url.pathname.startsWith('/fixture/')) {
    const side = url.pathname.slice('/fixture/'.length)
    if (side === 'before' || side === 'after') return send(pageHtml(side), 'text/html; charset=utf-8')
  }
  response.writeHead(404); response.end('not found')
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`
const browser = await chromium.launch()

/** Screenshot one fixture state; returns the page metrics it could see. */
/**
 * Crop to the composer card and anything anchored over it. The phone shots use
 * a 1080×1920 device canvas (360×640 CSS at DPR 3) so the composer is captured
 * at the user's screen ratio, but the evidence image itself stays focused on
 * the input area instead of a mostly-empty page.
 */
async function composerClip(page) {
  return page.evaluate(() => {
    const nodes = [
      document.querySelector('[data-composer-card]'),
      ...document.querySelectorAll('.ntr-nselect-menu, .ntr-acp-menu'),
      ...document.querySelectorAll('.ntr-acp-tag'),
    ]
    const boxes = nodes.map(node => node.getBoundingClientRect()).filter(rect => rect.width > 0 && rect.height > 0)
    if (boxes.length === 0) return undefined
    const pad = 12
    // Phone evidence keeps the full 1080px device width; the crop is vertical
    // only, so the card's side margins do not shrink the image below the
    // reviewed canvas width.
    const mobile = window.innerWidth <= 480
    const left = mobile ? 0 : Math.max(0, Math.min(...boxes.map(rect => rect.left)) - pad)
    const top = Math.max(0, Math.min(...boxes.map(rect => rect.top)) - pad)
    const right = mobile ? window.innerWidth : Math.min(window.innerWidth, Math.max(...boxes.map(rect => rect.right)) + pad)
    const bottom = Math.min(window.innerHeight, Math.max(...boxes.map(rect => rect.bottom)) + pad)
    return { x: left, y: top, width: right - left, height: bottom - top }
  })
}

async function shot(name, { side, agent, view, theme = 'light', width, height, lang = 'zh' }) {
  // 360×640 at DPR 3 is the phone-sized 1080×1920 canvas the user reviews on.
  const deviceScaleFactor = width <= 480 ? 3 : 2
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor })
  const query = new URLSearchParams({ agent, view, theme, lang })
  await page.goto(`${origin}/fixture/${side}?${query}`)
  await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === '1', null, { timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(180)
  const metrics = await page.evaluate(() => {
    const menu = document.querySelector('.ntr-nselect-menu, .ntr-acp-menu')
    return {
      menu: menu !== null,
      rows: document.querySelectorAll('.ntr-nselect-menu [role="menuitemradio"], .ntr-nselect-menu [role="menuitemcheckbox"], .ntr-acp-menu [role="menuitemradio"], .ntr-acp-menu-item').length,
      actions: document.querySelectorAll('.ntr-nselect-footer .ntr-nselect-action, .ntr-acp-menu-actions .ntr-acp-menu-action').length,
      trigger: document.querySelector('[data-ntr-selector="model"]') !== null ? 'native' : document.querySelector('.ntr-acp-chip') !== null ? 'chip' : 'none',
    }
  })
  if ((metrics.trigger === 'none' && view !== 'closed') || (view !== 'closed' && metrics.menu !== true)
    || (view !== 'closed' && view !== 'root' && metrics.rows + metrics.actions === 0)) {
    await page.close()
    return { ...metrics, skipped: true }
  }
  const layout = await page.evaluate(() => {
    const read = selector => {
      const element = document.querySelector(selector)
      if (element === null) return null
      const rect = element.getBoundingClientRect()
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height }
    }
    return {
      row: read('[data-control-row]'),
      tools: read('.tools'),
      trailing: read('.trailing'),
      model: read('[data-model-seat]'),
      permission: read('[data-permission-seat]'),
      send: read('[data-send]'),
    }
  })
  const file = resolve(shots, `${name}.png`)
  await mkdir(dirname(file), { recursive: true })
  const clip = await composerClip(page)
  await page.screenshot({ path: file, fullPage: false, ...(clip === undefined ? {} : { clip }) })
  await page.close()
  return { ...metrics, layout }
}

const captured = []
async function record(name, options) {
  const metrics = await shot(name, options)
  if (metrics.skipped !== true) captured.push({ name, ...options, layout: metrics.layout })
  return metrics
}

// 2. Before/after matrices.
for (const agent of VARIANTS) {
  await record(`before/${agent}/closed-light-1280`, { side: 'before', agent, view: 'closed', width: 1280, height: 360 })
  await record(`after/${agent}/closed-light-1280`, { side: 'after', agent, view: 'closed', width: 1280, height: 360 })
  await record(`before/${agent}/closed-light-360`, { side: 'before', agent, view: 'closed', width: 360, height: 640 })
  await record(`after/${agent}/closed-light-360`, { side: 'after', agent, view: 'closed', width: 360, height: 640 })
  await record(`before/${agent}/closed-dark-1280`, { side: 'before', agent, view: 'closed', theme: 'dark', width: 1280, height: 360 })
  await record(`after/${agent}/closed-dark-1280`, { side: 'after', agent, view: 'closed', theme: 'dark', width: 1280, height: 360 })
  if (agent === 'unloaded') continue
  await record(`before/${agent}/menu-light-1280`, { side: 'before', agent, view: 'menu', width: 1280, height: 620 })
  await record(`after/${agent}/root-light-1280`, { side: 'after', agent, view: 'root', width: 1280, height: 620 })
  await record(`before/${agent}/menu-dark-1280`, { side: 'before', agent, view: 'menu', theme: 'dark', width: 1280, height: 620 })
  await record(`after/${agent}/root-dark-1280`, { side: 'after', agent, view: 'root', theme: 'dark', width: 1280, height: 620 })
  await record(`after/${agent}/root-light-360`, { side: 'after', agent, view: 'root', width: 360, height: 640 })
  for (const pane of PANES) {
    await record(`after/${agent}/${pane}-light-1280`, { side: 'after', agent, view: pane, width: 1280, height: 680 })
  }
  await record(`after/${agent}/mode-light-360`, { side: 'after', agent, view: 'mode', width: 360, height: 640 })
}

// 3. Issue #42 acceptance: send stays inside the card and hittable at 320/360.
const narrow = []
for (const width of NARROW_WIDTHS) {
  for (const side of ['before', 'after']) {
    const page = await browser.newPage({ viewport: { width, height: 420 }, deviceScaleFactor: 1 })
    await page.goto(`${origin}/fixture/${side}?agent=claude&view=closed&theme=light&lang=zh`)
    await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === '1', null, { timeout: 20000 }).catch(() => {})
    const result = await page.evaluate(() => {
      const send = document.querySelector('[data-send]')
      const card = document.querySelector('[data-composer-card]')
      const trigger = document.querySelector('[data-ntr-selector="model"]') ?? document.querySelector('.ntr-acp-chip')
      if (!(send instanceof HTMLElement) || !(card instanceof HTMLElement)) return null
      const s = send.getBoundingClientRect()
      const c = card.getBoundingClientRect()
      const t = trigger?.getBoundingClientRect()
      const hit = document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2)
      return {
        inside: s.left >= c.left - 0.5 && s.right <= c.right + 0.5 && s.top >= c.top - 0.5 && s.bottom <= c.bottom + 0.5,
        hittable: hit === send || send.contains(hit),
        overlap: t === undefined ? false : !(t.right <= s.left || t.left >= s.right || t.bottom <= s.top || t.top >= s.bottom),
        triggerWidth: t?.width ?? 0,
      }
    })
    await page.close()
    narrow.push({ width, side, ...result })
  }
}
const failures = narrow.filter(entry => entry.side === 'after' && (entry.inside !== true || entry.hittable !== true || entry.overlap === true))

// A phone composer must keep the permission and model controls on the send
// button's line. The before side is expected to stack chips; the after side
// regressing to two rows is a visual failure, not a larger screenshot.
const rowChecks = captured
  .filter(entry => entry.side === 'after' && entry.width === 360 && entry.view === 'closed' && entry.layout?.send !== null)
  .map(entry => {
    const { layout } = entry
    const sameRow = target => target === null || target.height === 0 || Math.abs(target.top - layout.send.top) <= 6
    return { name: entry.name, singleRow: sameRow(layout.model) && sameRow(layout.permission), layout }
  })
const rowFailures = rowChecks.filter(entry => !entry.singleRow)

// 4. Comparison pages + index.
const variants = VARIANTS.filter(agent => agent !== 'unloaded')
const htmlEscape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
const img = (name, alt) => `<figure><img src="../shots/${name}.png" alt="${htmlEscape(alt)}"><figcaption>${htmlEscape(alt)}</figcaption></figure>`
for (const theme of THEMES) {
  for (const agent of variants) {
    const panes = PANES.filter(pane => captured.some(entry => entry.name === `after/${agent}/${pane}-light-1280`))
    const body = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${agent} · before/after</title>
<style>body{font:14px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC',sans-serif;margin:0;padding:24px;background:#eef0f3;color:#0f1115}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:28px 0 10px}p{margin:0 0 16px;color:#4b5563}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:16px}
figure{margin:0;background:#fff;border-radius:12px;box-shadow:0 1px 3px #0002;overflow:hidden}
img{display:block;width:100%;height:auto;background:#f9fafb}figcaption{padding:8px 10px;font-size:12px;color:#4b5563}
section{max-width:1320px;margin:0 auto}</style></head><body><section>
<h1>${agent} · 修改前 / 修改后</h1>
<p>两边都是本仓库真实组件 + 同一份 fake store（同一个 agent、同一个选择、同一份目录），只有待审代码不同。主题：${theme}。</p>
<h2>收起状态</h2><div class="grid">${img(`before/${agent}/closed-${theme}-1280`, '修改前 · 桌面')}${img(`after/${agent}/closed-${theme}-1280`, '修改后 · 桌面')}</div>
<h2>手机画布（1080 宽，裁输入区）</h2><div class="grid">${img(`before/${agent}/closed-light-360`, '修改前 · 窄屏')}${img(`after/${agent}/closed-light-360`, '修改后 · 窄屏')}</div>
<h2>选择器打开</h2><div class="grid">${img(`before/${agent}/menu-${theme}-1280`, '修改前 · 点开 agent 底座')}${img(`after/${agent}/root-${theme}-1280`, '修改后 · 根菜单（模型 / 推理等级 / 智能体 / 高级）')}</div>
${captured.some(entry => entry.name === `after/${agent}/mode-light-360`) ? `<h2>权限座位：agent mode（360）</h2><div class="grid">${img(`after/${agent}/mode-light-360`, '修改后 · 原生权限选择器样式的 mode 菜单')}</div>` : ''}
${panes.length === 0 ? '' : `<h2>修改后的各轴列表</h2><div class="grid">${panes.map(pane => img(`after/${agent}/${pane}-light-1280`, `修改后 · ${pane}`)).join('')}</div>`}
</section></body></html>`
    await writeFile(resolve(out, 'compare', `${agent}-${theme}.html`), body)
  }
}
const index = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>dsh-ntr composer before/after</title>
<style>body{font:14px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC',sans-serif;margin:0;padding:24px;background:#eef0f3;color:#0f1115}
h1{font-size:20px;margin:0 0 10px}a{color:#2557c7}ul{columns:2;margin:0;padding-left:18px}code{font-size:12px}</style></head><body>
<h1>dsh-ntr composer 前后对比</h1>
<p>真实组件 + fake store，在 GitHub Actions 中由 Playwright 截图；设计矩阵见 <code>tests/visual/capture.mjs</code>。</p>
<ul>${variants.flatMap(agent => THEMES.map(theme => `<li><a href="compare/${agent}-${theme}.html">${agent} · ${theme}</a></li>`)).join('')}</ul>
</body></html>`
await writeFile(resolve(out, 'index.html'), index)

const report = [
  '# Composer visual report',
  '',
  `Screenshots: ${captured.length}`,
  '',
  '## Issue #42 narrow composer (320 / 360)',
  '',
  '| width | side | send inside card | hittable | overlaps trigger |',
  '| ---: | :--- | :--- | :--- | :--- |',
  ...narrow.map(entry => `| ${entry.width} | ${entry.side} | ${entry.inside} | ${entry.hittable} | ${entry.overlap} |`),
  '',
  failures.length === 0 ? 'PASS: the after composer keeps the send button visible and hittable.' : `FAIL: ${failures.length} narrow state(s) break the send button.`,
  '',
  '## Phone footer rows',
  '',
  '| shot | permission/model on the send line | tops (send / model / permission / trailing) |',
  '| :--- | :--- | :--- |',
  ...rowChecks.map(entry => {
    const { layout } = entry
    const top = target => target === null ? '-' : Math.round(target.top)
    return `| ${entry.name} | ${entry.singleRow} | ${top(layout.send)} / ${top(layout.model)} / ${top(layout.permission)} / ${top(layout.trailing)} |`
  }),
  '',
  rowFailures.length === 0 ? 'PASS: every phone composer keeps one footer row.' : `FAIL: ${rowFailures.length} phone composer(s) wrap the footer.`,
].join('\n')
await writeFile(resolve(out, 'report.md'), report)
process.stdout.write(report + '\n')

await browser.close()
server.close()
await rm(bundles, { recursive: true, force: true })
if (failures.length > 0 || rowFailures.length > 0) process.exitCode = 1
