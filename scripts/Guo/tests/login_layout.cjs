const { test } = require('node:test')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')

test('登录页先适配官网窄屏，再打开可见登录入口，保留用户缩放且不操作验证页', async () => {
  const { load, context, state } = runtime()
  let injected,
    trigger,
    settings,
    closed = false,
    loaded = false
  context.WebViewController = class {
    constructor(opts) {
      settings = opts
    }
    async addUserScript(options) {
      assert.equal(loaded, false)
      injected = options
    }
    async loadURL(url) {
      assert.equal(url, 'https://hongguoduanju.com/')
      loaded = true
      return true
    }
    async present() {}
    async evaluateJavaScript(source) {
      trigger = source
    }
    async getCookies() {
      return []
    }
    dispose() {
      closed = true
    }
  }
  await load('account').login()
  assert.ok(closed)
  assert.equal(state.calls.length, 0)
  assert.equal(settings.ephemeral, true)
  assert.equal(settings.ignoresViewportScaleLimits, true)
  assert.equal(injected.injectionTime, 'documentStart')
  assert.equal(injected.forMainFrameOnly, true)
  function exercise(hostname) {
    let changed,
      observing = false,
      clicked = 0
    const viewport = { content: 'width=device-width,maximum-scale=1' }
    const buttons = [
      {
        textContent: '登录',
        offsetWidth: 0,
        click() {
          throw Error('误点隐藏入口')
        }
      },
      {
        textContent: '登录/注册',
        offsetWidth: 84,
        click() {
          throw Error('误提交表单')
        }
      },
      {
        textContent: ' 登录 ',
        offsetWidth: 40,
        click() {
          clicked++
        }
      }
    ]
    const sandbox = {
      location: { hostname, protocol: 'https:', pathname: '/' },
      setTimeout() {},
      setInterval() {},
      clearInterval() {},
      clearTimeout() {},
      MutationObserver: class {
        constructor(fn) {
          changed = fn
        }
        observe() {
          observing = true
        }
        disconnect() {
          observing = false
        }
      },
      document: {
        querySelectorAll: selector =>
          selector === 'button' ? buttons : selector.includes('viewport') ? (observing ? [viewport] : []) : [],
        querySelector: () => null
      }
    }
    vm.runInNewContext(injected.source, sandbox)
    changed?.()
    vm.runInNewContext(trigger, sandbox)
    return { clicked, content: viewport.content }
  }
  for (const host of ['hongguoduanju.com', 'www.hongguoduanju.com']) {
    const visible = exercise(host)
    assert.match(visible.content, /width=1360/)
    assert.match(visible.content, /user-scalable=yes/)
    assert.equal(visible.clicked, 1)
  }
  for (const host of ['security.snssdk.com', 'hongguoduanju.com.example.org']) {
    const blocked = exercise(host)
    assert.equal(blocked.clicked, 0)
    assert.equal(blocked.content, 'width=device-width,maximum-scale=1')
  }
})
