const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const root = path.resolve(__dirname, '..')
const clone = value => JSON.parse(JSON.stringify(value))

async function liveFetch(url, options) {
  if (!process.env.GUO_PROXY) return fetch(url, options)
  const args = [
    '--proxy',
    process.env.GUO_PROXY,
    '--location',
    '--silent',
    '--show-error',
    '--max-time',
    '20',
    '--write-out',
    '\n%{http_code}',
    url
  ]
  for (const [name, value] of Object.entries(options.headers || {})) args.push('--header', `${name}: ${value}`)
  if (options.method) args.push('--request', options.method)
  if (options.body) args.push('--data-binary', options.body)
  const { stdout } = await promisify(execFile)('curl', args, { signal: options.signal, maxBuffer: 16 * 1024 * 1024 })
  const separator = stdout.lastIndexOf('\n')
  const status = Number(stdout.slice(separator + 1))
  return { ok: status >= 200 && status < 300, status, text: async () => stdout.slice(0, separator) }
}

function runtime() {
  const cache = new Map()
  const state = {
    storage: new Map(),
    failWrite: false,
    effects: [],
    players: [],
    webViews: [],
    alerts: [],
    calls: [],
    audioActive: false,
    waits: [],
    values: [],
    files: new Map(),
    directories: new Set(),
    downloads: [],
    shellCalls: [],
    queues: [],
    realFiles: false,
    temporaryDirectory: '/sandbox/tmp'
  }
  class Data {
    constructor(value) {
      this.value = value
    }
    static fromRawString(value) {
      return new Data(Buffer.from(value))
    }
    static fromBase64String(value) {
      return new Data(Buffer.from(value, 'base64'))
    }
    toRawString() {
      return this.value.toString('utf8')
    }
    toHexString() {
      return this.value.toString('hex')
    }
  }
  class Player {
    constructor() {
      this.currentTime = 0
      this.duration = 0
      this.disposed = false
      this.timeControlStatus = 0
      state.players.push(this)
    }
    setSource(url, options) {
      this.source = url
      this.options = options
      return true
    }
    play(rate) {
      this.rate = rate
      this.playing = true
      this.timeControlStatus = 2
      return true
    }
    pause() {
      this.playing = false
      this.timeControlStatus = 0
    }
    dispose() {
      this.disposed = true
    }
  }
  class WebPlayer {
    constructor(options) {
      this.options = options
      this.disposed = false
      state.webViews.push(this)
    }
    async loadRequest(request) {
      this.request = request
      return true
    }
    dispose() {
      this.disposed = true
    }
  }
  const host = {
    AbortController,
    fetch: async (url, options) => {
      state.calls.push({ url, options })
      if (!state.fetch) throw new Error('测试禁止外网请求')
      return state.fetch(url, options)
    },
    useEffect: effect => {
      state.effects.push(effect)
    },
    useState: initial => {
      const value = typeof initial === 'function' ? initial() : initial
      const index = state.values.length
      state.values.push(value)
      return [
        value,
        next => {
          state.values[index] = typeof next === 'function' ? next(state.values[index]) : next
        }
      ]
    },
    useObservable: value => ({ value }),
    AppEvents: {
      scenePhase: {
        addListener: listener => {
          state.sceneChanged = listener
        },
        removeListener: () => {}
      }
    }
  }
  const vault = new Map()
  const context = vm.createContext({
    Keychain: {
      set: (key, value) => {
        vault.set(key, value)
        return true
      },
      get: key => vault.get(key) || null,
      remove: key => vault.delete(key)
    },
    console,
    UUID: { string: crypto.randomUUID },
    setTimeout: (callback, milliseconds, ...args) => {
      if (milliseconds > 0 && milliseconds <= 2000) {
        state.waits.push(milliseconds)
        return setTimeout(callback, 0, ...args)
      }
      return setTimeout(callback, milliseconds, ...args)
    },
    clearTimeout,
    setInterval,
    clearInterval,
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    Data,
    AVPlayer: Player,
    WebViewController: WebPlayer,
    TimeControlStatus: { paused: 0, waitingToPlayAtSpecifiedRate: 1, playing: 2 },
    FileManager: {
      documentsDirectory: '/sandbox/documents',
      copyFile: async (source, target) => {
        if (!state.files.has(source) || state.files.has(target)) throw new Error('拷贝失败')
        state.files.set(target, state.files.get(source))
      },
      get temporaryDirectory() {
        return state.temporaryDirectory
      },
      createDirectory: async directory => {
        if (state.realFiles) fs.mkdirSync(directory, { recursive: true })
        else state.directories.add(directory)
      },
      exists: async filename =>
        state.realFiles ? fs.existsSync(filename) : state.files.has(filename) || state.directories.has(filename),
      isFile: async filename =>
        state.realFiles ? fs.existsSync(filename) && fs.statSync(filename).isFile() : state.files.has(filename),
      remove: async filename => {
        if (state.realFiles) fs.rmSync(filename, { force: true, recursive: true })
        else {
          state.directories.delete(filename)
          for (const key of state.files.keys())
            if (key === filename || key.startsWith(filename + '/')) state.files.delete(key)
        }
      }
    },
    DownloadManager: {
      open: async options => {
        const queue = {
          options,
          disposed: false,
          dispose() {
            this.disposed = true
          },
          download: async options => {
            const task = {
              options,
              cancelled: false,
              removed: false,
              onProgress: null,
              async cancel() {
                this.cancelled = true
              },
              async remove() {
                this.removed = true
                if (state.realFiles) fs.rmSync(options.destination, { force: true })
                else state.files.delete(options.destination)
              },
              async waitUntilFinished() {
                if (state.performDownload) await state.performDownload(options)
                else state.files.set(options.destination, new Uint8Array([1, 2, 3]))
                return options.destination
              }
            }
            state.downloads.push(task)
            if (state.onDownload) state.onDownload(task)
            return task
          }
        }
        state.queues.push(queue)
        return queue
      }
    },
    Shell: {
      run: async (command, options) => {
        state.shellCalls.push({ command, options })
        if (state.shellRun) return state.shellRun(command, options)
        const output = command.match(/'([^']+\/playback\.mp4)'$/)?.[1]
        state.files.set(output, new Uint8Array([4, 5, 6]))
        return { exitCode: 0, output: '', timedOut: false, cancelled: false }
      }
    },
    Crypto: { md5: data => new Data(crypto.createHash('md5').update(data.value).digest()) },
    Storage: {
      get: key => (state.storage.has(key) ? clone(state.storage.get(key)) : null),
      set: (key, value) => {
        if (state.failWrite) return false
        state.storage.set(key, clone(value))
        return true
      }
    },
    SharedAudioSession: {
      setCategory: () => {},
      setActive: active => {
        state.audioActive = active
      }
    },
    Dialog: {
      alert: async message => {
        state.alerts.push(message)
      }
    }
  })
  function load(relative) {
    let filename = path.resolve(root, relative)
    if (!path.extname(filename)) filename += fs.existsSync(filename + '.ts') ? '.ts' : '.tsx'
    if (cache.has(filename)) return cache.get(filename).exports
    const module = { exports: {} }
    cache.set(filename, module)
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.React,
        jsxFactory: 'createElement'
      }
    }).outputText
    const requireLocal = name => {
      if (name === 'scripting') return host
      if (name === 'crypto' || name === 'buffer') return require(name)
      if (!name.startsWith('.')) throw new Error('禁止测试外部依赖：' + name)
      return load(path.resolve(path.dirname(filename), name))
    }
    vm.runInContext(`(function(require, module, exports) {${code}\n})`, context, { filename })(
      requireLocal,
      module,
      module.exports
    )
    return module.exports
  }
  return { state, load, context, host }
}

module.exports = { runtime, liveFetch, clone }
