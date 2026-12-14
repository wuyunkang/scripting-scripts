const { runtime } = require('./runtime.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const crypto = require('node:crypto')
function sdkRuntime() {
  const env = runtime()
  const { host, context, state } = env
  const secure = new Map()
  const assets = path.resolve(__dirname, '..')
  host.Script = { directory: assets }
  context.Keychain = {
    get: k => secure.get(k) || null,
    set: (k, v) => Boolean(secure.set(k, v)),
    remove: k => secure.delete(k)
  }
  context.Data.prototype.toBase64String = function () {
    return this.value.toString('base64')
  }
  context.FileManager.readAsData = async file => new context.Data(fs.readFileSync(file))
  context.FileManager.readAsString = async file => fs.readFileSync(file, 'utf8')
  context.WebViewController = class {
    constructor(options) {
      assert.equal(options.ephemeral, true)
      this.world = vm.createContext({
        TextEncoder,
        TextDecoder,
        atob,
        btoa,
        crypto: crypto.webcrypto,
        performance,
        setTimeout,
        clearTimeout,
        console,
        webkit: { messageHandlers: {} }
      })
      state.webViews.push(this)
    }
    async loadHTML(html) {
      assert.match(html, /default-src 'none'/)
      for (const [, code] of html.matchAll(/<script>([\s\S]+?)<\/script>/g)) vm.runInContext(code, this.world)
      return true
    }
    async addScriptMessageHandler(key, fn) {
      this.world.webkit.messageHandlers[key] = { postMessage: fn }
    }
    async callAsyncJavaScript(body, args) {
      const names = Object.keys(args).join(',')
      return vm.runInContext('(async function(' + names + '){' + body + '})', this.world)(...Object.values(args))
    }
    dispose() {
      this.world = null
      this.disposed = true
    }
  }
  return { ...env, secure }
}

async function sdkFetch(url, options) {
  const host = new URL(url).hostname
  assert.ok(host.endsWith('.fqnovel.com') || host === 'hongguoduanju.com')
  const r = await fetch(url, { ...options, body: options.body?.value || options.body })
  r.data = async () => {
    const bytes = Buffer.from(await r.arrayBuffer())
    return { size: bytes.length, toBase64String: () => bytes.toString('base64') }
  }
  r.cookies = r.headers.getSetCookie().map(line => {
    const [name, ...rest] = line.split(';')[0].split('=')
    return { name, value: rest.join('=') }
  })
  return r
}

module.exports = { sdkRuntime, sdkFetch }
