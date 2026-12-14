// 仅用本地 WebKit 运行 openhongguo 的 Go WebAssembly，所有网络请求由 Scripting 完成。
import { AbortController, fetch, Script } from 'scripting'
import type { AbortSignal } from 'scripting'
import type { Row } from './parse'

const profileKey = 'guo.sdk.guest.1'
const allowedMethods = ['resolvePlayback', 'search', 'suggest', 'hotSearch', 'searchCues', 'person', 'personWorks']
const allowedPaths = [
  '/novel/player/multi_video_model/player/v1',
  '/novel/player/video_model/v1/',
  '/reading/bookapi/search/tab/v',
  '/reading/bookapi/search/suggest/v1/',
  '/reading/bookapi/search/cue/v1/',
  '/reading/bookapi/plan/v1/',
  '/reading/user/profile/get/v1/'
]

interface Request {
  method: string
  url: string
  body?: string
  headers: Record<string, string>
}

export async function sdkTransport(request: Request, signal?: AbortSignal) {
  const endpoint = request.url.split('?')[0]
  const path = endpoint.replace(/^https:\/\/api5-normal-sinfonlinea\.fqnovel\.com\//, '/')
  const register = endpoint === 'https://log5-applog-lq.fqnovel.com/service/2/device_register/'
  if (
    (!register && !allowedPaths.includes(path) && !/^\/novel\/commentapi\/user\/profile\/\d+\/v1$/.test(path)) ||
    !['GET', 'POST'].includes(request.method) ||
    !endpoint.startsWith('https://')
  ) {
    throw new Error('红果接口地址无效')
  }
  const body = request.body ? Data.fromBase64String(request.body) : undefined
  if (request.body && !body) throw new Error('红果请求格式异常')
  const response = await fetch(request.url, {
    method: request.method,
    body,
    headers: request.headers,
    signal,
    timeout: 12,
    handleRedirect: async () => null
  })
  const data = await response.data()
  if (data.size > 8 * 1024 * 1024) throw new Error('红果响应过大')
  const cookies: Record<string, string> = {}
  if (register) {
    for (const item of response.cookies || []) {
      if (['ttreq', 'store-region', 'store-region-src'].includes(item.name)) cookies[item.name] = item.value
    }
  }
  // URLSession 已解压内容，不把响应头中的 gzip 再交给 Go。
  return { status: response.status, headers: {}, body: data.toBase64String(), cookies }
}

const runSDK = `
  const send = (name, value) => globalThis.webkit.messageHandlers[name].postMessage(value)
  const decode = text => {
    const str = atob(text)
    const bytes = new Uint8Array(str.length)
    for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i)
    return bytes
  }
  const go = new Go()
  const { instance } = await WebAssembly.instantiate(decode(binary), go.importObject)
  void go.run(instance)
  const profile = {
    load: async () => saved || null,
    save: async text => {
      await send('guest', text)
      saved = text
    },
    reset: async () => { saved = '' }
  }
  const transport = async ({url, method, body, headers}) => {
    const data = body?.length ? btoa(String.fromCharCode(...body)) : ''
    const res = await send('transport', { url, method, headers, body: data })
    return { ...res, body: decode(res.body) }
  }
  const rt = globalThis.__openhongguo
  const client = rt.newClient({ profile, transport, options: '{"retryAttempts":1,"deviceResets":0}' })
  if (client.error) return { error: client.error.code || 'UNKNOWN' }
  try {
    return { output: await client.call(method, input) }
  } catch (error) {
    return { error: error?.code || 'UNKNOWN' }
  }
`

const stopReasons: Record<string, string> = {
  AUTHENTICATION_REQUIRED: '本集需要在红果登录后观看',
  RATE_LIMITED: '红果请求过于频繁，请稍后再试',
  CHALLENGE_REQUIRED: '请在红果完成验证后再试',
  DEVICE_REJECTED: '红果未接受当前设备',
  DRM_PROTECTED: '本集需要官方播放器授权'
}
export class SdkAccessError extends Error {}

async function run(method: string, args: unknown[], signal?: AbortSignal): Promise<Row> {
  if (signal?.aborted) throw new Error('请求已取消')
  if (!allowedMethods.includes(method) || typeof Script === 'undefined' || !Script.directory) {
    throw new Error('当前环境未提供本地红果组件')
  }
  const root = Script.directory + '/sdk/'
  const [runtime, wasm] = await Promise.all([
    FileManager.readAsString(root + 'wasm_exec.js'),
    FileManager.readAsData(root + 'openhongguo.wasm')
  ])
  if (signal?.aborted) throw new Error('请求已取消')
  const web = new WebViewController({ ephemeral: true })
  const controller = new AbortController()
  const cancel = () => {
    controller.abort()
    web.dispose()
  }
  signal?.addEventListener('abort', cancel)
  const timeout = setTimeout(cancel, 30000)
  try {
    const html =
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'\"><script>" +
      runtime +
      '</script>'
    if (!(await web.loadHTML(html))) throw new Error('本地红果组件加载失败')
    web.onNavigationAction = () => 'cancel'
    await web.addScriptMessageHandler('transport', (request: Request) => sdkTransport(request, controller.signal))
    await web.addScriptMessageHandler('guest', (text: string) => {
      if (!text || text.length > 16384 || !Keychain.set(profileKey, text)) throw new Error('无法保存红果匿名档案')
      return true
    })
    const reply = await web.callAsyncJavaScript<{ error?: string; output?: string }>(runSDK, {
      binary: wasm.toBase64String(),
      method,
      input: JSON.stringify(args),
      saved: Keychain.get(profileKey) || ''
    })
    if (controller.signal.aborted) throw new Error('已取消')
    if (reply.error && stopReasons[reply.error]) throw new SdkAccessError(stopReasons[reply.error])
    if (!reply.output) throw new Error('红果组件未返回结果')
    const value = JSON.parse(reply.output)
    return Array.isArray(value) ? { items: value } : value || {}
  } catch (error) {
    if (signal?.aborted) throw new Error('请求已取消')
    if (error instanceof SdkAccessError) throw error
    throw new Error(controller.signal.aborted ? '红果组件运行超时' : '红果组件暂不可用')
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
    if (!controller.signal.aborted) web.dispose()
  }
}

// 只在首次匿名注册时串行，避免多个栏目同时创建设备档案。
let registering: Promise<void> | undefined
export async function sdkCall(method: string, args: unknown[], signal?: AbortSignal): Promise<Row> {
  while (registering) await registering
  if (typeof Keychain === 'undefined' || Keychain.get(profileKey)) return run(method, args, signal)
  const result = run(method, args, signal)
  registering = result
    .then(
      () => {},
      () => {}
    )
    .finally(() => {
      registering = undefined
    })
  return result
}
