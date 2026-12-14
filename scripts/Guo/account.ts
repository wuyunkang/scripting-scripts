/** 红果登录与账号请求改编自 MyDouyin/internal/hg/{auth,account}.go。 */
import { fetch } from 'scripting'
import { identity } from './hongguo'
import { numericID, object, parseJSON, string, type Row } from './parse'
import { playerHeaders } from './player_sign'
import { queryString } from './sign'
import { favorites, history, mergedHistory, reservations, type Call } from './cloud'
import { library, mergeCloud } from './store'

type Session = { account: { name: string; id: string }; cookie: string }
const website = 'https://hongguoduanju.com/'
const vault = 'guo.auth.v1'
const sessionNames = ['sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard', 'sid_ucp_v1', 'ssid_ucp_v1', 'tt_sessionid']
const allowed = new Set([
  ...sessionNames,
  'uid_tt',
  'uid_tt_ss',
  'passport_csrf_token',
  'passport_auth_status',
  'passport_auth_status_ss'
])
let epoch = 0
export let cooldown = 0
class ProfileUnavailable extends Error {}

export function loginHeader(cookies: { domain: string; name: string; value: string }[]) {
  const kept = cookies.filter(
    c =>
      /^\.?(?:www\.)?hongguoduanju\.com$/i.test(c.domain) && allowed.has(c.name) && /^[^\x00-\x20\x7f;]+$/.test(c.value)
  )
  if (!kept.some(c => sessionNames.includes(c.name))) throw Error('未完成红果登录')
  return kept.map(c => c.name + '=' + c.value).join('; ')
}
function saved(): Session | null {
  const value = Keychain.get(vault)
  return value ? JSON.parse(value) : null
}
export function currentAccount() {
  return saved()?.account || null
}

function requestFor(cookie: string, generation = epoch): Call {
  return async (path, params, payload) => {
    if (generation !== epoch) throw Error('账号已切换')
    const reporting = path.includes('/read_history/update/') || path.includes('/read_progress/upload/')
    if (reporting && Date.now() < cooldown) throw Error('请求频繁，稍后再试')
    if (!/^\/(?:reading\/|novel\/commentapi\/)[\w/]+$/.test(path)) throw Error('账号请求路径无效')
    const dev = identity()
    const now = Date.now()
    const query = queryString({
      ...params,
      aid: '8662',
      app_name: 'novelread',
      version_code: '73532',
      version_name: '7.3.5.32',
      manifest_version_code: '73532',
      update_version_code: '73532',
      channel: 'update_64',
      device_platform: 'android',
      os: 'android',
      ssmix: 'a',
      device_type: '25053RT47C',
      device_brand: 'Redmi',
      language: 'zh',
      os_api: '36',
      os_version: '16',
      resolution: '1280*2772',
      dpi: '520',
      ac: 'wifi',
      device_id: dev.deviceId,
      iid: dev.installId,
      _rticket: String(now)
    })
    let body = JSON.stringify(payload)
    // 仅这两类接口要求数值 ID，避免转为 Number 后损失精度。
    if (path.includes('read_history/update')) body = body.replace(/"(book_id|vid)":"(\d+)"/g, '"$1":$2')
    if (path.includes('uncover_subscribe')) body = body.replace(/"item_id":"(\d+)"/, '"item_id":$1')
    const headers: Record<string, string> = {
      Cookie: cookie,
      'Content-Type': 'application/json; charset=utf-8',
      Accept: 'application/json',
      'User-Agent': 'com.phoenix.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3)',
      'x-ss-dp': '8662',
      'Sdk-Version': '2',
      lc: '101',
      'x-reading-request': now + '-' + Math.floor(Math.random() * 2147483647),
      ...playerHeaders(query, body || '', dev.deviceId, now)
    }
    if (payload?.comment_source) {
      headers['Comment-Source'] = '601'
      headers['Server-Channel'] = '1000'
    }
    const result = await fetch('https://api5-normal-sinfonlinea.fqnovel.com' + path + '?' + query, {
      method: payload ? 'POST' : 'GET',
      timeout: 15,
      headers,
      body,
      handleRedirect: async () => null
    }).catch(() => {
      throw Error('红果账号网络异常，请稍后重试')
    })
    if (!result.ok && path === '/reading/user/info/v1/' && (result.status === 404 || result.status >= 500))
      throw new ProfileUnavailable('红果账号资料接口暂不可用')
    if (!result.ok) throw Error('红果账号请求失败（HTTP ' + result.status + '）')
    const text = await result.text()
    if (generation !== epoch) throw Error('账号已切换')
    if (!text || text.length > 4 * 1024 * 1024) throw Error('红果账号响应异常')
    let row: Row
    try {
      row = object(parseJSON(text))
    } catch {
      throw Error('无法读取红果账号响应')
    }
    const code = string(row, 'code', 'status_code') || string(object(row.BaseResp), 'StatusCode')
    if (code === '100' && reporting) {
      const seconds =
        Number(object(row.data).min_ban_time) ||
        Number(string(row, 'message').match(/min_ban_time"?\s*[:=]\s*(\d+)/)?.[1])
      const wait = seconds > 0 ? Math.min(600, Math.max(30, seconds)) : 90
      cooldown = Math.max(cooldown, Date.now() + wait * 1000)
    }
    if (code !== '0' || Number(object(row.BaseResp).StatusCode || 0) !== 0)
      throw Error(code === '100' ? '请求频繁，稍后再试' : '账号请求未获确认，请重新登录或稍后再试')
    return object(row.data)
  }
}
export function authenticated() {
  const session = saved()
  if (!session) throw Error('请先在设置中登录红果')
  return requestFor(session.cookie)
}

export async function authorize(cookie: string) {
  const call = requestFor(cookie)
  const data = await call('/reading/user/info/v1/').catch(error => {
    if (!(error instanceof ProfileUnavailable)) throw error
    return call('/reading/user/info/v')
  })
  const id = string(data, 'biz_user_id')
  if (data.is_login === false || !id || id === '0') throw Error('请先用红果 App 开通账号后重新登录')
  const account = { id, name: string(data, 'user_name', 'name') || '红果用户' }
  if (
    !Keychain.set(vault, JSON.stringify({ cookie, account }), {
      synchronizable: false,
      accessibility: 'unlocked_this_device'
    })
  )
    throw Error('无法保存登录，请检查系统钥匙串')
  epoch++
}

// 官网根据布局宽度选择移动版。仅改首页原有的 viewport，让窄屏也能显示官方登录入口。
const homeOnly = `if (location.protocol !== 'https:' || location.pathname !== '/' ||
  !['hongguoduanju.com', 'www.hongguoduanju.com'].includes(location.hostname)) return`
const loginLayout = `(() => {
  ${homeOnly}
  const content = 'width=1360, user-scalable=yes'
  const apply = () => {
    for (const tag of document.querySelectorAll('meta[name="viewport"]')) {
      if (tag.content !== content) tag.content = content
    }
  }
  const observer = new MutationObserver(apply)
  observer.observe(document, {subtree:true, childList:true, attributes:true, attributeFilter:['content']})
  apply()
  setTimeout(() => observer.disconnect(), 10000)
})()`
const openLogin = `(() => {
  ${homeOnly}
  let attempts = 0
  function open() {
    if (document.querySelector('[class*="login-dialog"]')) return
    const button = Array.from(document.querySelectorAll('button')).find(item =>
      item.offsetWidth > 0 && item.textContent.trim() === '登录')
    if (button) button.click()
    else if (++attempts < 12) setTimeout(open, 250)
  }
  open()
})()`

export async function login(): Promise<void> {
  const web = new WebViewController({
    ephemeral: true,
    preferredContentMode: 'desktop',
    ignoresViewportScaleLimits: true
  })
  web.onNavigationAction = a =>
    !a.isMainFrame || /^https:\/\/(?:(?:www\.)?hongguoduanju\.com|security\.snssdk\.com)\//.test(a.url || '')
      ? 'allow'
      : 'cancel'
  let timer: ReturnType<typeof setInterval> | undefined
  try {
    await web.addUserScript({ source: loginLayout, injectionTime: 'documentStart', forMainFrameOnly: true })
    const started = web.loadURL(website)
    const shown = web.present({ navigationTitle: '登录红果' })
    if (await started) {
      await web.evaluateJavaScript(openLogin).catch(() => {})
      timer = setInterval(() => {
        void web
          .getCookies(website)
          .then(cookies => {
            if (cookies.some(c => sessionNames.includes(c.name) && c.value)) web.dismiss()
          })
          .catch(() => {})
      }, 1200)
    }
    await shown
    const cookies = await web.getCookies(website)
    if (cookies.some(c => sessionNames.includes(c.name))) await authorize(loginHeader(cookies))
  } finally {
    clearInterval(timer)
    web.dispose()
  }
}

export function logout() {
  if (!Keychain.remove(vault)) throw Error('未能清除登录')
  epoch++
  cooldown = 0
  Storage.set('guo.cloud.enabled', false)
}

export async function sendDanmaku(seriesId: string, episodeId: string, seconds: number, text: string) {
  text = text.trim().replace(/\s+/g, ' ')
  if (!numericID(seriesId) || !numericID(episodeId) || !Number.isFinite(seconds)) throw Error('分集无效')
  if (!text || [...text].length > 100) throw Error('请输入 1 至 100 字的弹幕')
  const ms = Math.max(0, Math.round(seconds * 1000))
  const data = await authenticated()(
    '/novel/commentapi/comment/add/v1/',
    {},
    {
      aid: 8662,
      comment_source: 601,
      server_channel: 1000,
      comment_type: 20,
      commit_source: 1500,
      data_type: 20,
      group_type: 30,
      group_id: episodeId,
      text,
      rich_text: [],
      business_param: {
        book_id: seriesId,
        offset_time: ms,
        offset: ms,
        color: '#FFFFFF',
        danmaku_type: 1,
        ignore_urge_rule: false,
        shark_param: {
          enter_from: 'MainFragmentActivity',
          previous_page: '',
          page_list: 'MainFragmentActivity',
          type: 'short_play',
          aid: '8662'
        }
      }
    }
  )
  const id = string(object(data.comment_info || data.comment), 'comment_id') || string(data, 'comment_id')
  if (!numericID(id) || id === '0') throw Error('红果未确认发送，请查看弹幕后再试')
}

export async function sync() {
  const stamp = epoch
  const call = authenticated()
  const results = await Promise.allSettled([
    favorites(call),
    reservations(call, false),
    reservations(call, true),
    history(call, 2),
    history(call, 3),
    history(call, 4)
  ] as const)
  if (stamp !== epoch) throw Error('账号已切换')
  if (results.every(r => r.status === 'rejected')) throw Error('同步失败，请检查网络和登录状态')
  const [f, waiting, online, ...viewed] = results
  const shelf = {
    follows: f.status === 'fulfilled' ? f.value : [],
    reservations: [
      ...(waiting.status === 'fulfilled' ? waiting.value : []),
      ...(online.status === 'fulfilled' ? online.value : [])
    ],
    history: mergedHistory(
      viewed.flatMap(v => (v.status === 'fulfilled' ? v.value : [])),
      library().history
    )
  }
  mergeCloud(shelf)
  const failed = ['追剧', '待上线', '已上线', '短剧历史', '专辑历史', '单集历史'].filter(
    (_, i) => results[i].status === 'rejected'
  )
  return failed.length
    ? failed.join('、') + '未同步'
    : '追剧 ' +
        shelf.follows.length +
        ' 部 · 历史 ' +
        shelf.history.length +
        ' 部 · 预约 ' +
        shelf.reservations.length +
        ' 部'
}
