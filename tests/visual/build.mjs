/**
 * Bundle one checkout's real composer components for the screenshot page.
 * Runs in GitHub Actions only (the repo forbids local browser/build runs for
 * this open-source project).
 */
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import process from 'node:process'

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
if (args.checkout === undefined || args.entry === undefined || args.out === undefined || args.head === undefined) {
  process.stderr.write('usage: node tests/visual/build.mjs --checkout <dir> --entry <file> --out <file> --head <dir>\n')
  process.exit(2)
}

const checkout = resolve(args.checkout)
const head = resolve(args.head)
const require = createRequire(resolve(head, 'package.json'))
const esbuild = require('esbuild')

await esbuild.build({
  absWorkingDir: checkout,
  entryPoints: [resolve(checkout, args.entry)],
  outfile: resolve(args.out),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome120',
  jsx: 'automatic',
  nodePaths: [resolve(head, 'node_modules')],
  alias: {
    '@deepseek-ai/dsh-client-ui-primitives': resolve(checkout, 'tests/visual/primitives-visual.tsx'),
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
})
