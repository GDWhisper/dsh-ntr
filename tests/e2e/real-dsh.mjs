#!/usr/bin/env node
/**
 * Real-DSH end-to-end verification and screenshot capture in Playwright.
 *
 * Boots an isolated `@deepseek-ai/dsh` web instance with this checkout of
 * `dsh-ntr` installed, configures all available built-in ACP agents (plus
 * Antigravity `update_steps` reproduction), drives real conversations in
 * Chromium, verifies `AcpPlanDock` and chat responses, and writes screenshots
 * plus `summary.json` / `summary.md`.
 */

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startApiBridge } from './api-bridge.mjs'

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))

function parseArgs(argv) {
  let out = resolve(REPO_ROOT, 'artifacts', 'e2e-dsh')
  let agentsFilter
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--out' && argv[i + 1]) out = resolve(argv[++i])
    else if (argv[i] === '--agents' && argv[i + 1]) agentsFilter = new Set(argv[++i].split(',').map(s => s.trim()).filter(Boolean))
  }
  return { out, agentsFilter }
}

function whichBin(name) {
  try {
    return execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n')[0] || undefined
  } catch {
    return undefined
  }
}

function writeJson(filePath, data) {
  mkdirSync(resolve(filePath, '..'), { recursive: true })
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

function configureAgentHomes({ apiUrl, apiKey, bridgeUrl, model }) {
  const home = homedir()
  const baseV1 = `${apiUrl.replace(/\/+$/, '')}/v1`

  writeJson(join(home, '.config', 'opencode', 'opencode.json'), {
    $schema: 'https://opencode.ai/config.json',
    provider: {
      newapi: {
        npm: '@ai-sdk/openai-compatible',
        name: 'NewAPI',
        options: { baseURL: baseV1, apiKey },
        models: { [model]: { name: model } },
      },
    },
    model: `newapi/${model}`,
  })

  writeJson(join(home, '.qwen', 'settings.json'), {
    security: { auth: { selectedType: 'openai' } },
    // Qwen Code ships `todo_write` disabled by default: unless the setting is
    // on, the tool is never registered, the model answers "not available in
    // the current environment" and no plan update ever reaches the client.
    tools: { todoWrite: { enabled: true } },
  })

  writeJson(join(home, '.pi', 'agent', 'models.json'), {
    providers: {
      newapi: {
        baseUrl: baseV1,
        apiKey,
        api: 'openai-completions',
        models: [{ id: model, name: model }],
      },
    },
  })
  writeJson(join(home, '.pi', 'agent', 'settings.json'), {
    defaultProvider: 'newapi',
    defaultModel: model,
    quietStartup: true,
  })

  mkdirSync(join(home, '.omp', 'agent'), { recursive: true })
  writeFileSync(join(home, '.omp', 'agent', 'models.yml'), [
    'providers:',
    '  newapi:',
    `    baseUrl: "${baseV1}"`,
    `    apiKey: "${apiKey}"`,
    '    api: "openai-completions"',
    '    models:',
    `      - id: "${model}"`,
    `        name: "${model}"`,
    '',
  ].join('\n'), 'utf8')
  writeFileSync(join(home, '.omp', 'agent', 'config.yml'), [
    'modelRoles:',
    `  default: "newapi/${model}"`,
    '',
  ].join('\n'), 'utf8')

  mkdirSync(join(home, '.codex'), { recursive: true })
  writeJson(join(home, '.codex', 'auth.json'), { OPENAI_API_KEY: 'e2e-bridge-key' })
  writeFileSync(join(home, '.codex', 'config.toml'), [
    `model = "${model}"`,
    'model_provider = "newapi"',
    'approval_policy = "never"',
    'sandbox_mode = "workspace-write"',
    '',
    // Codex 0.152 turned the planning tool into an opt-in: without this the
    // model has no `update_plan` at all and answers "not available in this
    // environment's toolset", so Codex can never emit a plan update.
    '[tools.update_plan]',
    'enabled = true',
    '',
    '[model_providers.newapi]',
    'name = "NewAPI"',
    `base_url = "${bridgeUrl}/v1"`,
    'env_key = "OPENAI_API_KEY"',
    'wire_api = "responses"',
    '',
  ].join('\n'), 'utf8')
}

function buildAgentDefs({ workspace, apiUrl, apiKey, bridgeUrl, model, filter }) {
  const candidates = []
  const agyScript = join(REPO_ROOT, 'tests', 'e2e', 'agy-update-steps-agent.mjs')
  candidates.push({
    id: 'agy',
    title: 'Antigravity CLI',
    command: `node ${JSON.stringify(agyScript)}`,
    kind: 'wire-sim',
    prompt: 'Inspect the workspace and track progress with update_steps.',
    plan: 'required',
  })

  if (apiKey !== '') {
    const openAiEnv = {
      OPENAI_API_KEY: apiKey,
      OPENAI_BASE_URL: `${apiUrl.replace(/\/+$/, '')}/v1`,
      OPENAI_MODEL: model,
    }
    // Every ACP agent publishes its checklist through its own tool name, and the
    // plan update is only emitted once that exact tool runs. Naming the tool in
    // the prompt is what makes the plan-dock assertion meaningful: a missing
    // dock means the agent never surfaced a todo list, so the run must fail
    // instead of quietly passing with a plan-less screenshot.
    const checklistPrompt = (toolName, fallback = '') => [
      `Call your \`${toolName}\` tool right now (do NOT run shell commands or read other directories) to record this 3-step plan:`,
      '1) "Inspect README.md" (completed)',
      '2) "Summarize project purpose" (in_progress)',
      '3) "Final verification" (pending)',
      fallback,
      'Then reply with one short confirmation sentence.',
    ].filter(Boolean).join(' ')

    if (whichBin('opencode')) {
      candidates.push({ id: 'opencode', title: 'OpenCode', command: 'opencode acp', kind: 'real-llm', prompt: checklistPrompt('todowrite'), plan: 'required' })
    }
    if (whichBin('qwen')) {
      candidates.push({ id: 'qwen', title: 'Qwen Code', command: 'qwen --acp', env: openAiEnv, kind: 'real-llm', prompt: checklistPrompt('todo_write'), plan: 'required' })
    }
    if (whichBin('claude-agent-acp')) {
      candidates.push({
        id: 'claude',
        title: 'Claude Code',
        command: 'claude-agent-acp',
        env: {
          ANTHROPIC_BASE_URL: bridgeUrl,
          ANTHROPIC_AUTH_TOKEN: 'e2e-bridge-key',
          ANTHROPIC_API_KEY: 'e2e-bridge-key',
          ANTHROPIC_MODEL: model,
          ANTHROPIC_DEFAULT_SONNET_MODEL: model,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
          // Claude Code 2.1.233+ keeps the todo/task tools off unless the model
          // is one of its own older ids; a third-party model id leaves them out
          // of both the resident and the deferred tool list, so `ToolSearch`
          // answers "No matching deferred tools found". This env var restores
          // the very tools the adapter turns into ACP plan updates.
          CLAUDE_CODE_ENABLE_TODO_TOOLS: '1',
        },
        kind: 'real-llm',
        // Headless SDK sessions expose the Task* tools instead of TodoWrite;
        // the adapter renders either shape as an ACP plan.
        prompt: checklistPrompt('TodoWrite', 'If `TodoWrite` is not exposed, call `TaskCreate` instead.'),
        plan: 'required',
      })
    }
    if (whichBin('codex-acp')) {
      candidates.push({
        id: 'codex',
        title: 'Codex',
        command: 'codex-acp',
        env: { OPENAI_API_KEY: 'e2e-bridge-key', OPENAI_BASE_URL: `${bridgeUrl}/v1` },
        kind: 'real-llm',
        prompt: checklistPrompt('update_plan'),
        plan: 'required',
      })
    }
    if (whichBin('omp')) {
      candidates.push({ id: 'omp', title: 'Oh My Pi', command: 'omp acp', env: openAiEnv, kind: 'real-llm', prompt: checklistPrompt('todo'), plan: 'required' })
    }
    if (whichBin('pi-acp')) {
      // Pi ships no todo/plan tool, and `pi-acp` only forwards tool calls and
      // messages (no plan updates). It still proves the NTR chat surface works,
      // but it must never be presented as a plan-dock screenshot.
      candidates.push({ id: 'pi', title: 'Pi Coding Agent', command: 'pi-acp', env: { ...openAiEnv, PI_OFFLINE: '1' }, kind: 'real-llm', prompt: 'Read README.md and summarize it in one sentence.', plan: 'unsupported' })
    }
    if (whichBin('codebuddy')) {
      candidates.push({ id: 'codebuddy', title: 'CodeBuddy Code', command: 'codebuddy --acp', env: openAiEnv, kind: 'real-llm', prompt: checklistPrompt('todo_write'), plan: 'optional', optional: true })
    }
    if (whichBin('qodercli')) {
      candidates.push({ id: 'qoder', title: 'Qoder', command: 'qodercli --acp', env: openAiEnv, kind: 'real-llm', prompt: checklistPrompt('todo_write'), plan: 'optional', optional: true })
    }
  }

  return candidates.filter(c => filter === undefined || filter.has(c.id)).map(c => ({
    ...c,
    def: {
      id: c.id,
      title: c.title,
      command: c.command,
      args: [],
      ...(c.env ? { env: c.env } : {}),
      cwd: workspace,
      allowedCwdRoots: [workspace],
    },
  }))
}

function runDshPluginAdd(dshHome) {
  execFileSync('dsh', ['plugin', '--profile', 'web', 'add', REPO_ROOT], {
    env: { ...process.env, DSH_HOME: dshHome },
    stdio: 'inherit',
  })
}

async function startDshWeb({ dshHome, stateDir }) {
  const child = spawn('dsh', ['--profile', 'web', '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    env: { ...process.env, DSH_HOME: dshHome, DSH_NTR_STATE_DIR: stateDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  const url = await new Promise((resolveUrl, rejectUrl) => {
    const timer = setTimeout(() => {
      rejectUrl(new Error(`Timed out waiting for dsh web URL.\nLogs:\n${logs}`))
    }, 60_000)
    const onChunk = chunk => {
      const text = chunk.toString('utf8')
      logs += text
      const match = /dsh web:\s+(http:\/\/127\.0\.0\.1:\d+\S*)/.exec(logs)
      if (match) {
        clearTimeout(timer)
        resolveUrl(match[1])
      }
    }
    child.stdout.on('data', onChunk)
    child.stderr.on('data', onChunk)
    child.once('exit', code => {
      clearTimeout(timer)
      rejectUrl(new Error(`dsh web exited prematurely (${String(code)}).\nLogs:\n${logs}`))
    })
  })
  return { child, url, getLogs: () => logs }
}

async function dismissOnboarding(page) {
  let cleanTicks = 0
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    const continueBtn = page.locator('button:visible').filter({ hasText: /^(Continue|继续)$/i }).first()
    if (await continueBtn.isVisible().catch(() => false)) {
      cleanTicks = 0
      if (await continueBtn.isEnabled().catch(() => false)) {
        await continueBtn.click()
        await page.waitForTimeout(400)
        continue
      }
    }

    const skipBtn = page.locator('button:visible').filter({ hasText: /^(Configure later|稍后配置|Skip|跳过|Enter|进入)$/i }).first()
    if (await skipBtn.isVisible().catch(() => false)) {
      cleanTicks = 0
      if (await skipBtn.isEnabled().catch(() => false)) {
        await skipBtn.click()
        await page.waitForTimeout(400)
        continue
      }
    }

    const closeBtn = page.locator('[role="dialog"] button[aria-label="Close"], [role="dialog"] button[aria-label="关闭"], dialog button[aria-label="Close"], dialog button[aria-label="关闭"]').first()
    if (await closeBtn.isVisible().catch(() => false)) {
      cleanTicks = 0
      if (await closeBtn.isEnabled().catch(() => false)) {
        await closeBtn.click()
        await page.waitForTimeout(400)
        continue
      }
    }

    const isInert = await page.evaluate(() => document.getElementById('root')?.hasAttribute('inert') ?? false)
    if (!isInert) {
      cleanTicks += 1
      if (cleanTicks >= 5) break
    } else {
      cleanTicks = 0
    }
    await page.waitForTimeout(300)
  }

  await page.waitForFunction(() => {
    const root = document.getElementById('root')
    return root !== null && !root.hasAttribute('inert')
  }, { timeout: 10_000 })
}

async function selectWorkspaceAndPreset(page, workspaceDir) {
  await dismissOnboarding(page)
  await page.waitForSelector('[data-composer-seat]', { timeout: 30_000 })

  // Choose workspace when hero prompts for one.
  const chooseWs = page.locator('button[aria-label="Choose workspace"], button[aria-label="选择工作区"]').first()
  if (await chooseWs.isVisible().catch(() => false)) {
    await chooseWs.click()
    const dialog = page.locator('[role="dialog"]').last()
    await dialog.waitFor({ state: 'visible', timeout: 10_000 })
    const editPathBtn = dialog.locator('button[aria-label="Edit path"], button[aria-label="编辑路径"]').first()
    await editPathBtn.click()
    const pathInput = dialog.locator('input[aria-label="Edit path"], input[aria-label="编辑路径"]').first()
    await pathInput.fill(workspaceDir)
    await pathInput.press('Enter')
    const confirmBtn = dialog.locator('button').filter({ hasText: /^(Open|Choose|Select|Confirm|打开|选择|确定)$/i }).last()
    await confirmBtn.waitFor({ state: 'visible', timeout: 10_000 })
    await page.waitForFunction(
      () => {
        const dialogs = document.querySelectorAll('[role="dialog"]')
        const last = dialogs[dialogs.length - 1]
        if (!last) return false
        const btns = [...last.querySelectorAll('button')]
        const openBtn = btns.find(b => /^(Open|Choose|Select|Confirm|打开|选择|确定)$/i.test((b.textContent ?? '').trim()))
        return openBtn !== undefined && !openBtn.disabled
      },
      { timeout: 10_000 },
    )
    await confirmBtn.click()
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
  }

  // Ensure NTR preset (`acp` / "NTR 模式") is active for new sessions and current hero.
  if (await page.locator('[data-ntr-selector="model"]').count() === 0) {
    const moreBtn = page.locator('button:visible').filter({ hasText: /^(More|更多)$/i }).last()
    if (await moreBtn.isVisible().catch(() => false)) {
      await moreBtn.click()
      const settingsItem = page.locator('[role="menuitem"]:visible, button:visible').filter({ hasText: /^(Settings|设置)$/i }).first()
      await settingsItem.waitFor({ state: 'visible', timeout: 5_000 })
      await settingsItem.click()
    } else {
      await page.keyboard.press('Control+Alt+,')
    }
    const presetNav = page.locator('button, [role="tab"], [role="menuitem"]').filter({ hasText: /Agent presets|智能体预设/i }).first()
    await presetNav.waitFor({ state: 'visible', timeout: 15_000 })
    await presetNav.click()
    const acpCard = page.locator('[data-agent-preset-id="acp"]').first()
    await acpCard.waitFor({ state: 'visible', timeout: 10_000 })
    const setDefaultBtn = acpCard.locator('button').first()
    if (await setDefaultBtn.isEnabled().catch(() => false)) {
      await setDefaultBtn.click()
      await page.waitForTimeout(300)
    }
    const closeSettings = page.locator('button[aria-label="Close"], button[aria-label="关闭"], button[aria-label="Back"], button[aria-label="返回"]').first()
    if (await closeSettings.isVisible().catch(() => false)) {
      await closeSettings.click()
    } else {
      await page.keyboard.press('Escape')
    }
    await page.waitForTimeout(300)
  }

  // If the already-mounted hero still shows Standard mode, switch its preset chip to NTR 模式.
  if (await page.locator('[data-ntr-selector="model"]').count() === 0) {
    const heroPreset = page.locator('button:visible').filter({ hasText: /Standard mode|标准模式|PTC mode|Minimal mode/i }).first()
    if (await heroPreset.isVisible().catch(() => false)) {
      await heroPreset.click()
      const ntrOption = page.locator('[role="menuitem"]:visible, [role="menuitemradio"]:visible, [role="option"]:visible, button:visible').filter({ hasText: /NTR 模式|NTR/i }).first()
      await ntrOption.waitFor({ state: 'visible', timeout: 10_000 })
      await ntrOption.click()
    }
  }

  await page.waitForSelector('[data-ntr-selector="model"]', { timeout: 20_000 })
}

async function startFreshConversationAndSelectAgent(page, agentTitle, agentId, isFirst) {
  if (!isFirst) {
    const newBtn = page.locator('button:visible').filter({ hasText: /^(New session|新建会话)$/i }).first()
    await newBtn.click()
    await page.waitForSelector('[data-ntr-selector="model"]', { timeout: 15_000 })
    await page.waitForTimeout(400)
  }
  const modelTrigger = page.locator('[data-ntr-selector="model"]').first()
  const menu = page.locator('.ntr-nselect-list[role="menu"]').first()
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await modelTrigger.click()
    if (await menu.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false)) break
    await page.waitForTimeout(300)
  }
  await menu.waitFor({ state: 'visible', timeout: 10_000 })

  const agentCell = menu.locator('button[role="menuitem"]').filter({ hasText: /Agent|智能体/i }).first()
  if (await agentCell.isVisible().catch(() => false)) {
    await agentCell.click()
    await page.waitForTimeout(250)
  }

  const option = page.locator('.ntr-nselect-list[role="menu"] button[role="menuitemradio"]').filter({ hasText: agentTitle }).first()
  await option.waitFor({ state: 'attached', timeout: 10_000 })
  await option.scrollIntoViewIfNeeded().catch(() => {})
  await option.waitFor({ state: 'visible', timeout: 5_000 })
  await option.click()
  await page.waitForTimeout(250)
  if (await page.locator('.ntr-nselect-list[role="menu"]').isVisible().catch(() => false)) {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(150)
  }
}

async function runAgentTurn(page, candidate, shotsDir) {
  const editor = page.locator('[contenteditable="true"]').first()
  await editor.click()
  await page.keyboard.type(candidate.prompt, { delay: 4 })
  const sendBtn = page.locator('button[aria-label="Send message"], button[aria-label="发送消息"]').first()
  await sendBtn.click()

  // Wait until streaming finishes, auto-allowing any stray permission dock if shown.
  const stopSelector = 'button[aria-label="Stop generating"], button[aria-label="停止生成"]'
  await page.waitForSelector(stopSelector, { timeout: 10_000 }).catch(() => {})
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    const allowBtn = page.locator('[data-testid="acp-permission-dock"] button, button:visible').filter({ hasText: /^(Allow once|Allow always|Allow|允许)$/i }).first()
    if (await allowBtn.isVisible().catch(() => false)) {
      await allowBtn.click().catch(() => {})
    }
    const running = await page.locator(stopSelector).count() > 0
    if (!running) break
    await page.waitForTimeout(400)
  }
  if (await page.locator(stopSelector).count() > 0) {
    throw new Error('Timed out waiting for turn generation to finish (180s)')
  }
  await page.waitForTimeout(600)

  const screenshots = []
  const dock = page.locator('[data-testid="acp-plan-dock"]').first()
  const hasPlanDock = await dock.isVisible().catch(() => false)
  let stepCount = 0

  await page.mouse.move(10, 10)
  await page.waitForTimeout(200)

  if (hasPlanDock) {
    const collapsedShot = `${candidate.id}-collapsed-light.png`
    await page.screenshot({ path: join(shotsDir, collapsedShot), fullPage: false })
    screenshots.push(collapsedShot)

    const toggle = dock.locator('button.ntr-plan-header').first()
    await toggle.click()
    await dock.locator('.ntr-plan-list').waitFor({ state: 'visible', timeout: 5_000 })
    stepCount = await dock.locator('.ntr-plan-item').count()
    await page.mouse.move(10, 10)
    await page.waitForTimeout(250)

    const expandedLight = `${candidate.id}-expanded-light.png`
    await page.screenshot({ path: join(shotsDir, expandedLight), fullPage: false })
    screenshots.push(expandedLight)

    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(250)
    const expandedDark = `${candidate.id}-expanded-dark.png`
    await page.screenshot({ path: join(shotsDir, expandedDark), fullPage: false })
    screenshots.push(expandedDark)
    await page.emulateMedia({ colorScheme: 'light' })
  } else {
    const chatShot = `${candidate.id}-chat-light.png`
    await page.screenshot({ path: join(shotsDir, chatShot), fullPage: false })
    screenshots.push(chatShot)
  }

  const bodyText = await page.evaluate(() => document.body.innerText)
  if (/This turn failed|session_init_failed|ended the turn with no visible output/i.test(bodyText)) {
    const match = bodyText.match(/((?:This turn failed|\[dsh-ntr\] agent)[^\n]*)/i)
    throw new Error(match ? match[1] : 'Turn failed')
  }

  if (candidate.plan === 'required' && !hasPlanDock) {
    throw new Error(`no plan/todo checklist surfaced for "${candidate.id}" — the AcpPlanDock never rendered, so this agent produced no todo screenshot worth publishing`)
  }

  return { hasPlanDock, stepCount, screenshots }
}

async function main() {
  const { out, agentsFilter } = parseArgs(process.argv)
  const apiKey = process.env.E2E_NEWAPI_KEY ?? ''
  const apiUrl = process.env.E2E_NEWAPI_URL ?? 'https://ai.cgxyserver.xyz'
  const model = process.env.E2E_MODEL ?? 'DeepSeek-V4.1-Flash'

  rmSync(out, { recursive: true, force: true })
  const shotsDir = join(out, 'screenshots')
  const runtimeRoot = join(tmpdir(), `dsh-ntr-e2e-${String(process.pid)}`)
  rmSync(runtimeRoot, { recursive: true, force: true })
  const dshHome = join(runtimeRoot, 'dsh-home')
  const stateDir = join(runtimeRoot, 'dsh-ntr-state')
  const workspace = join(runtimeRoot, 'workspace')
  mkdirSync(shotsDir, { recursive: true })
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(workspace, 'README.md'), '# dsh-ntr E2E Workspace\n\nReal DSH + ACP verification project.\n', 'utf8')
  writeJson(join(workspace, 'package.json'), { name: 'e2e-workspace', version: '1.0.0', private: true })

  const bridge = apiKey ? await startApiBridge({ targetBaseUrl: apiUrl, apiKey, defaultModel: model }) : undefined
  if (apiKey) {
    configureAgentHomes({ apiUrl, apiKey, bridgeUrl: bridge?.baseUrl ?? apiUrl, model })
  }

  const candidates = buildAgentDefs({
    workspace,
    apiUrl,
    apiKey,
    bridgeUrl: bridge?.baseUrl ?? apiUrl,
    model,
    filter: agentsFilter,
  })

  writeJson(join(stateDir, 'agents.json'), {
    defaultAgentId: candidates[0]?.id ?? 'agy',
    approvalDeadlines: {
      mode: 'auto',
      permissionTimeoutMs: 0,
      elicitationTimeoutMs: 0,
      questionTimeoutMode: 'cancel',
    },
    agents: candidates.map(c => c.def),
  })

  runDshPluginAdd(dshHome)
  const dsh = await startDshWeb({ dshHome, stateDir })
  const results = []

  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' })
    const page = await context.newPage()
    try {
      await page.goto(dsh.url, { waitUntil: 'networkidle', timeout: 45_000 })
      await selectWorkspaceAndPreset(page, workspace)
    } catch (err) {
      await page.screenshot({ path: join(shotsDir, 'setup-error.png') }).catch(() => {})
      throw err
    }

    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i]
      console.log(`[e2e] testing agent: ${candidate.id} (${candidate.kind})`)
      try {
        await startFreshConversationAndSelectAgent(page, candidate.title, candidate.id, i === 0)
        const outcome = await runAgentTurn(page, candidate, shotsDir)
        results.push({ id: candidate.id, title: candidate.title, kind: candidate.kind, plan: candidate.plan, status: 'passed', ...outcome })
        console.log(`[e2e] ${candidate.id}: passed (planDock=${String(outcome.hasPlanDock)}, steps=${String(outcome.stepCount)})`)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        const errShot = `${candidate.id}-error.png`
        await page.screenshot({ path: join(shotsDir, errShot) }).catch(() => {})
        const authSkipped = candidate.optional === true && /Authentication required/i.test(message)
        const status = authSkipped ? 'skipped' : 'failed'
        results.push({ id: candidate.id, title: candidate.title, kind: candidate.kind, plan: candidate.plan, optional: candidate.optional === true, status, error: message, screenshots: [errShot] })
        console.error(`[e2e] ${candidate.id}: ${status} — ${message}`)
      }
    }
  } finally {
    writeFileSync(join(out, 'dsh.log'), dsh.getLogs(), 'utf8')
    await browser.close()
    dsh.child.kill('SIGTERM')
    await bridge?.close()
    rmSync(runtimeRoot, { recursive: true, force: true })
  }

  writeJson(join(out, 'summary.json'), { model, dshUrl: dsh.url, results })
  const mdLines = [
    '| Agent | Kind | Plan | Status | Plan Dock | Steps | Screenshots |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...results.map(r => `| ${r.id} | ${r.kind} | ${r.plan ?? 'optional'} | ${r.status} | ${r.hasPlanDock ? 'yes' : 'no'} | ${String(r.stepCount ?? 0)} | ${(r.screenshots ?? []).join(', ')} |`),
    '',
  ]
  writeFileSync(join(out, 'summary.md'), mdLines.join('\n'), 'utf8')
  console.log(mdLines.join('\n'))

  // A filtered run (`--agents claude`) only checks what it was asked to run.
  const ranAgy = candidates.some(c => c.id === 'agy')
  const agyOk = !ranAgy || results.some(r => r.id === 'agy' && r.status === 'passed' && r.hasPlanDock)
  const requiredFailed = results.some(r => r.optional !== true && r.status === 'failed')
  // Belt and braces: a plan-required agent that "passed" without a dock would
  // still be a failure for this PR's visual verification.
  const planMissed = results.some(r => r.plan === 'required' && r.status === 'passed' && !r.hasPlanDock)
  const realPassed = results.filter(r => r.kind === 'real-llm' && r.status === 'passed').length
  if (!agyOk || requiredFailed || planMissed || (apiKey !== '' && realPassed === 0)) {
    process.exitCode = 1
  }
}

await main()
