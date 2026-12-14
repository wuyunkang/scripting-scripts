const { readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { createHash } = require('node:crypto')
const { zipSync } = require('fflate')

const repo = resolve(__dirname, '../..')
const root = join(repo, 'scripts/Guo')

function bundle() {
  const names = [
    'script.json',
    'LICENSE',
    'NOTICE',
    'tests/device_verify.ts',
    'sdk/GO_LICENSE',
    'sdk/LICENSE',
    'sdk/wasm_exec.js',
    'sdk/openhongguo.wasm'
  ]
  for (const prefix of ['', 'views/']) {
    for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
      if (entry.isFile() && /^[\w-]+\.tsx?$/.test(entry.name)) names.push(prefix + entry.name)
    }
  }
  const files = Object.fromEntries(
    names.sort().map(name => {
      const data = readFileSync(join(root, name))
      return [name, name.startsWith('sdk/') ? data : Buffer.from(data.toString('utf8').replace(/\r\n/g, '\n'))]
    })
  )
  return zipSync(files, { level: 9, mtime: new Date(2020, 0, 1) })
}

if (require.main === module) {
  const bytes = bundle()
  const hash = createHash('sha256').update(bytes).digest('hex')
  for (const name of ['Guo.scripting', 'Guo.zip']) {
    writeFileSync(join(repo, name), bytes)
    console.log(name, bytes.length, hash)
  }
}

module.exports = { bundle, root }
