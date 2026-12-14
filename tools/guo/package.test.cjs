const { test } = require('node:test')
const assert = require('node:assert/strict')
const { unzipSync } = require('fflate')
const { readFileSync } = require('node:fs')
const { join, posix } = require('node:path')
const { bundle, root } = require('./bundle.cjs')

test('安装包可复现，脚本直接位于根目录，依赖完整，不含本地配置或其他项目', async () => {
  const bytes = bundle()
  const digest = data => require('node:crypto').createHash('sha256').update(data).digest('hex')
  assert.equal(digest(bytes), digest(bundle()))
  const files = unzipSync(bytes)
  const names = Object.keys(files)
  for (const file of [
    'index.tsx',
    'script.json',
    'LICENSE',
    'NOTICE',
    'sdk/GO_LICENSE',
    'sdk/LICENSE',
    'sdk/wasm_exec.js',
    'sdk/openhongguo.wasm',
    'tests/device_verify.ts',
    'views/Player.tsx',
    'media_stream.ts',
    'follow_updates.ts',
    'season_groups.ts',
    'diagnostics.ts',
    'views/CatalogBrowse.tsx'
  ])
    assert.ok(files[file], file)
  assert.equal(
    names.some(n => /node_modules|\.cjs|\.log|\.env|tsconfig|^\.|^scripts\/|\.d\.ts/.test(n)),
    false
  )
  const manifest = JSON.parse(Buffer.from(files['script.json']).toString())
  assert.equal(manifest.name, 'Guo')
  assert.equal(manifest.version, '2.1.1')
  assert.equal(manifest.version, require('./package.json').version)
  assert.ok(
    Buffer.from(files['views/Settings.tsx'])
      .toString()
      .includes('红果鉴 ' + manifest.version)
  )
  assert.ok(WebAssembly.validate(files['sdk/openhongguo.wasm']))
  for (const [file, bytes] of Object.entries(files)) {
    const source = readFileSync(join(root, file))
    const expected = file.startsWith('sdk/') ? source : Buffer.from(source.toString('utf8').replace(/\r\n/g, '\n'))
    assert.equal(digest(bytes), digest(expected), file)
    if (!/\.tsx?$/.test(file)) continue
    for (const [, ref] of Buffer.from(bytes)
      .toString()
      .matchAll(/from ['"]([^'"]+)['"]/g)) {
      if (['scripting', 'buffer', 'crypto'].includes(ref)) continue
      const path = posix.join(posix.dirname(file), ref)
      assert.ok(files[path + '.ts'] || files[path + '.tsx'], file + ' -> ' + path)
    }
  }
})
