const { readdirSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const { join, resolve } = require('node:path')
const repo = resolve(__dirname, '../..')
const dir = 'scripts/Guo/tests'
const env = { ...process.env, NODE_PATH: join(__dirname, 'node_modules') }
if (process.argv.includes('--live')) {
  for (const name of ['GUO_LIVE', 'GUO_FFMPEG', 'GUO_MEDIA_LIVE', 'GUO_CATALOG_LIVE']) env[name] = '1'
}
function run(...args) {
  const result = spawnSync(process.execPath, args, { cwd: repo, env, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status || 1)
}
run(require.resolve('typescript/bin/tsc'), '-p', 'scripts/Guo')
const tests = readdirSync(join(repo, dir)).filter(f => f.endsWith('.cjs') && !f.endsWith('runtime.cjs'))
run('--test', '--test-concurrency=1', ...tests.map(f => join(dir, f)), join(__dirname, 'package.test.cjs'))
