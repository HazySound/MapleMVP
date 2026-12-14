import gsap from 'gsap'
import { hasData, pyReady, runtime, type PyApi } from './api'
import { REDUCED } from './format'
import { initPlan, requestPlan } from './plan.svelte'
import { buildBase, buildState, simulate as simCalc } from './core/engine'
import type { Base } from './core/engine'
import type { Bare, HistoryPage, HistoryQuery, Progress, Raw, Sim, State, TierKey } from './types'

/** 화면 위를 덮는 상태. null이면 대시보드만 보인다. */
export type Overlay = null | 'boot' | 'first-sync' | 'login' | 'first-error'

export const app = $state({
  view: 'dash' as 'dash' | 'plan' | 'eff' | 'hold' | 'qna',
  data: null as State | null,
  sim: null as Sim | null,
  extra: 0,
  target: 'red' as TierKey,
  targetPicked: false, // 목표 등급을 사용자가 직접 골랐는지 (고르기 전까지는 현재 등급을 따라간다)
  overlay: 'boot' as Overlay,
  syncing: false,
  progress: null as Progress | null,
  loginOpened: false,
  loggedOut: false,   // 넥슨 로그인이 풀린 상태
  error: null as string | null, // 데이터는 있는데 동기화에 실패했을 때
  showHistory: false,
  showPcRoom: false,
  showImport: false,
  showReset: '' as '' | 'local' | 'all',   // 데이터 지우기 확인 창 (웹). local: 이 기기만, all: 계정까지
  showSignIn: false,   // 로그인 안내 창 (웹)
  signInForQna: false,   // 게시판에서 로그인 안내를 연 경우 (안내 문구가 다르다)
  user: null as { id: string; nick: string; tag: number; admin?: boolean } | null,   // 카카오로 로그인한 사람 (웹)
  syncingUp: false,  // 계정에 올리는 중
  savedAt: 0,        // 계정에 마지막으로 올린 시각 (0이면 아직 못 올렸다)
  importing: false,  // 북마클릿이 넥슨에서 읽어 보내는 중 (웹)
  importError: '',   // 북마클릿이 알려 온 실패 사유
  importNote: '',    // 가져오기는 됐지만 알려 줄 것 (넥슨쇼핑을 못 읽었거나 예전 북마크)
  importNeedShop: false,   // 넥슨캐시 내역은 받았고 넥슨쇼핑 쿠폰만 남았다. 가져오기 창이 넥슨쇼핑 쪽으로 안내한다
  importPoke: 0,     // 북마클릿이 이 화면을 부른 횟수. 다음에 누를 곳을 짚어 준다
  bmGuide: false,    // 옛 북마크를 썼다. 가져오기 창에서 화면을 어둡게 하고 북마크 단추만 비춰 다시 등록하게 한다
  bmOk: false,       // 옛 북마크를 쓰던 브라우저에서 새 북마크가 처음 들어왔다. 확인됐다고 알린다
  maximized: false,
  web: false,        // 브라우저에서 도는 중 (넥슨 수집을 직접 못 한다)
  simBusy: false,    // 시뮬레이션 금액이 움직이는 중
  simTarget: 0,      // 움직여 가는 목표 금액 (0이면 원래대로 돌아가는 중)
  theme: 'dark' as 'dark' | 'light',
  medal: false,   // MVP 등급 카드 가운데: false=합계, true=메달
  previewTier: null as TierKey | null,   // 개발자용: 다른 등급으로 바꿔서 보기
  history: null as HistoryPage | null,
  firstError: '',
})

let py: PyApi
let base: Base | null = null
export const getBase = () => base

/** 원본(파이썬) + TS 코어 계산 = 화면 상태 */
function compute(raw: Raw): State {
  base = buildBase(raw.rows, raw.pcroom)
  const { rows, pcroom, ...rest } = raw
  return { ...rest, ...buildState(base, raw.fixedAt ?? 0) }
}

function apply(raw: Raw, initial: boolean) {
  const s = compute(raw)
  app.data = s
  // 기본 목표는 '지금 등급 유지'. 직접 고르기 전까지는 동기화로 등급이 바뀌면 같이 따라간다
  // (첫 화면은 동기화 전 캐시라 등급이 낮게 나올 수 있어서, 거기서 굳으면 안 된다)
  if (initial || !app.targetPicked) app.target = s.current ?? 'bronze'
  if (app.extra === 0) app.sim = s.sim
  else requestSim(app.extra)
  if (initial) initPlan(py, s)
  else requestPlan()
}

function handle(s: Raw | Bare) {
  const first = !app.data
  if (hasData(s)) { apply(s, first); app.loggedOut = s.loggedOut }
  app.error = null
  if (s.status === 'needs_login') {
    app.loggedOut = true
    app.overlay = 'login'
  } else if (s.status === 'error') {
    if (hasData(s)) { app.error = s.message; app.overlay = null }
    else { app.firstError = s.message ?? ''; app.overlay = 'first-error' }
  } else if (hasData(s)) {
    app.overlay = null
  }
}

export async function boot() {
  py = await pyReady()
  app.web = runtime.web
  window.__mvp = {
    onProgress: p => { app.progress = p },
    onLoggedIn: () => {
      app.loginOpened = false
      if (!app.data) app.overlay = 'first-sync'   // 로그인 안내를 내리고 수집 화면으로 넘어간다
      refresh()
    },
  }
  if (app.web) {
    // 서버에 물어보는 동안 로그인 단추가 떴다가 이름으로 바뀌는 것을 막는다.
    // 쿠키는 30일짜리라 대개 그대로 로그인 상태다. 아니면 곧 아래에서 치운다
    app.user = cachedUser()
    await listenWeb()
    ;(await import('./qna.svelte')).initBoard()
    void signedIn()
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void comeBack() })
  }
  py.get_ui().then(ui => {
    if (typeof ui?.medal === 'boolean') app.medal = ui.medal
    if (ui?.theme === 'light' || ui?.theme === 'dark') setTheme(ui.theme)
  })
  const s = await py.get_state()
  if (s.status === 'empty') app.overlay = 'first-sync'
  else handle(s)
  if (s.status !== 'needs_login') refresh()   // 로그인부터 해야 하면 수집은 로그인한 뒤에
}

export async function refresh() {
  if (app.syncing) return
  app.previewTier = null
  app.syncing = true
  app.progress = null
  if (!app.data && app.overlay !== 'login') app.overlay = 'first-sync'
  try {
    handle(await py.refresh())
  } finally {
    app.syncing = false
    app.progress = null
  }
}

// ---- 구매내역 보관함 ----
let historySeq = 0
export async function history(qry: HistoryQuery) {
  const seq = ++historySeq
  const r = await py.history(qry.page, qry.size, qry.q, qry.start, qry.end, qry.sort, qry.desc)
  if (seq === historySeq) app.history = r // 늦게 온 응답은 버린다
}

export function exportHistory(qry: Omit<HistoryQuery, 'page' | 'size'>) {
  return py.export_history(qry.q, qry.start, qry.end, qry.sort, qry.desc)
}

/** 목표 등급을 직접 고른다. 이 뒤로는 동기화해도 바뀌지 않는다. */
export function setTarget(k: TierKey) {
  app.target = k
  app.targetPicked = true
}

/** 캡처에서 숫자 후보를 뽑아 온다. 어느 것이 맞는지는 core/scan이 고른다 */
export function pcroomScan(dataUrl = '', scale = 0) {
  return py.pcroom_scan(dataUrl, scale)
}

export async function pcroomSave(weeks: Record<string, number>) {
  handle(await py.pcroom_save(weeks))
  if (app.web) void pushUp()
}

/** 북마클릿이 보내온 구매내역이 저장된 뒤 화면을 다시 만든다 */
export async function reloadWeb() {
  handle(await py.get_state())
}

/**
 * 탭으로 돌아오면 다시 계산하고, 로그인해 있으면 계정 것도 다시 받는다.
 * 휴대폰은 탭을 며칠씩 새로 받지 않고 이어 띄워, 목요일이 지나도 지난주 기준으로 '맞춤 완료'를 보이고
 * PC에서 고친 것도 안 들어왔다(2026-10-12 사용자 제보). 1분 안에 다시 오면 그냥 둔다.
 * 맞추기 창을 열어 두었거나 가져오는 중이면 손대지 않는다
 */
let shownAt = Date.now()
async function comeBack() {
  if (Date.now() - shownAt < 60_000 || app.showPcRoom || app.syncing || app.importing) return
  shownAt = Date.now()
  if (app.user) await signedIn()
  else await reloadWeb()
}

/**
 * 로그인해 있으면 계정에 둔 것을 내려받아 합친다.
 *
 * 로그인은 있으면 좋은 것이지 없으면 안 되는 것이 아니다. 실패해도 이 브라우저에
 * 저장된 것으로 앱은 그대로 돌아간다.
 */
async function signedIn() {
  const acc = await import('./web/account')
  const u = await acc.me()
  rememberUser(u)
  if (!u) {
    app.user = null   // 30일이 지났거나 다른 데서 로그아웃했다
    return
  }
  app.user = u
  app.savedAt = lastSaved()
  void (await import('./qna.svelte')).checkNotes()
  const v = await acc.pull()
  if (!v) return
  const { mergeVault } = await import('./web/api')
  mergeVault(v.rows, v)
  // 계정 쪽 효율표 입력값이 더 새것이면 화면에도 바로 반영한다
  ;(await import('./eff.svelte')).reloadEff()
  await (await import('./plan.svelte')).reloadPlan()
  await reloadWeb()
  // 이 브라우저에만 있던 것이 있으면 계정에도 올려 둔다
  void pushUp()
}

/**
 * 지금 쿠키가 누구인지 다시 묻고 이름표만 바꾼다.
 * 같은 브라우저의 다른 탭에서 다른 계정으로 로그인하면 쿠키가 바뀌는데, 이 탭 화면은 모른다.
 */
export async function refreshUser() {
  const u = await (await import('./web/account')).me()
  rememberUser(u)
  app.user = u
}

/** 다른 탭이 로그인·로그아웃하면 이름표를 바로 맞춘다(그 탭이 적어 둔 것을 본다) */
export function followOtherTabs(onChange: () => void) {
  addEventListener('storage', e => {
    if (e.key !== USER) return
    try {
      const u = e.newValue ? (JSON.parse(e.newValue) as Me) : null
      app.user = u?.id ? u : null
    } catch { app.user = null }
    onChange()
  })
}

/**
 * 계정에 마지막으로 올린 시각.
 *
 * 새로 고치면 메모리에 있던 것은 날아가는데, 그 직후 signedIn이 다시 올리기 전까지
 * 잠깐 '아직 못 올림'으로 보인다. 그 깜빡임을 없애려고 브라우저에 적어 둔다.
 */
/**
 * 마지막으로 확인된 사람.
 *
 * 로그인 여부는 쿠키가 쥐고 있는데, 그건 브라우저가 우리에게 안 보여 준다.
 * 서버에 한 번 물어야 알 수 있고 그동안 화면은 '로그아웃'처럼 보인다.
 * 지난번에 누구였는지 적어 두고 먼저 그려서, 그 깜빡임을 없앤다.
 *
 * 여기 적힌 것으로 무엇을 열어 주지는 않는다. 이름표일 뿐이고,
 * 실제 내려받기는 쿠키를 들고 서버에 다시 묻는다.
 */
const USER = 'maplemvp.user'
type Me = { id: string; nick: string; tag: number; admin?: boolean }
function cachedUser(): Me | null {
  try {
    const raw = localStorage.getItem(USER)
    const u = raw ? (JSON.parse(raw) as Me) : null
    return u?.id ? u : null
  } catch {
    return null
  }
}
function rememberUser(u: Me | null) {
  try {
    if (u) localStorage.setItem(USER, JSON.stringify(u))
    else localStorage.removeItem(USER)
  } catch { /* 막혀 있으면 이번 세션만 기억한다 */ }
}

const SAVED_AT = 'maplemvp.savedAt'
const lastSaved = () => {
  try { return Number(localStorage.getItem(SAVED_AT)) || 0 } catch { return 0 }
}
const stamp = (t: number) => { try { localStorage.setItem(SAVED_AT, String(t)) } catch { /* 막혀 있다 */ } }

/**
 * 북마크 버전. 브라우저는 북마크바를 보여 주지 않아서, 누른 북마크가 보내는 버전으로만 안다.
 * 마지막으로 본 버전을 이 브라우저에 적어 두고, 옛것이면 가져오기 창을 열 때도 미리 안내한다.
 * 3: 청약철회한 결제를 거른다(2026-11-15). 버전을 올리면 BM_NOW도 같이 올린다
 */
export const BM_NOW = 3
const BM_KEY = 'maplemvp.bmVer'
const bmSeen = () => { try { return Number(localStorage.getItem(BM_KEY)) || 0 } catch { return 0 } }

/** 북마크가 연결해 왔다. 옛것이면 안내를 켜고, 옛것을 쓰던 브라우저에 새것이 오면 확인됐다고 알린다 */
export function seenBookmark(ver: number) {
  const prev = bmSeen()
  try { localStorage.setItem(BM_KEY, String(ver)) } catch { /* 막혀 있으면 이번에만 안내한다 */ }
  if (ver < BM_NOW) { app.bmGuide = true; app.bmOk = false; return }
  if (app.bmGuide || (prev && prev < BM_NOW)) app.bmOk = true
  app.bmGuide = false
}

/** 가져오기 창을 열 때. 이 브라우저가 마지막으로 쓴 북마크가 옛것이면 한 세션에 한 번 미리 안내한다 */
let bmAsked = false
export function bmCheckOnOpen() {
  const v = bmSeen()
  if (bmAsked || !v || v >= BM_NOW) return
  bmAsked = true
  app.bmGuide = true
}

/** 지금 가진 것을 계정에 올린다. 로그인 전이면 아무 일도 없다 */
export async function pushUp(): Promise<void> {
  if (!app.user || app.syncingUp) return
  app.syncingUp = true
  try {
    const [acc, api] = [await import('./web/account'), await import('./web/api')]
    if (await acc.push(api.snapshot())) {
      app.savedAt = Date.now()
      stamp(app.savedAt)
    }
  } finally {
    app.syncingUp = false
  }
}

/** 화면에 보일 이름을 정한다. 막혔으면 그 이유를 돌려준다 */
export async function setNick(nick: string): Promise<string> {
  const acc = await import('./web/account')
  const r = await acc.rename(nick)
  if (r.user) {
    app.user = r.user
    rememberUser(r.user)
  }
  return r.why ?? ''
}

/**
 * 로그아웃.
 *
 * 이 기기에 받아 둔 것은 기본으로 남긴다. 내 PC에서 잠깐 나갔다 들어오는 것이
 * 흔한 일이고, 그때마다 다시 받게 하면 느리다. 남의 PC였으면 같이 지운다.
 */
export async function signOut(alsoHere = false): Promise<void> {
  // 지우고 나가면 아직 안 올라간 것이 사라진다. 먼저 올린다
  if (alsoHere) await pushUp()
  const acc = await import('./web/account')
  await acc.logout()
  app.user = null
  rememberUser(null)
  app.savedAt = 0
  stamp(0)
  if (alsoHere) await clearWeb()
}

/**
 * 전부 지우고 처음 상태로. 로그인해 있으면 계정 것도 지운다(안 지우면 다음에 열 때 계정에서 그대로 돌아온다).
 * 계정 것을 못 지웠으면 아무것도 지우지 않고 false. 성공하면 화면을 새로 띄운다(clearWeb)
 */
export async function wipeAll(): Promise<boolean> {
  if (app.user) {
    // 올리던 것이 지운 뒤에 도착하면 되살아난다. 끝나기를 기다리고, 지우는 동안 새로 올리지 못하게 막는다
    while (app.syncingUp) await new Promise(r => setTimeout(r, 100))
    app.syncingUp = true
    if (!await (await import('./web/account')).wipe()) { app.syncingUp = false; return false }
  }
  await clearWeb()
  return true
}

/**
 * 탈퇴. 계정에 있는 것을 모두 지우고 이 기기에 남은 것도 함께 치운다.
 *
 * 둘 중 하나만 지우면 탈퇴한 것처럼 보이지 않는다. 계정만 지우면 화면에는
 * 그대로 남아 있고, 기기만 지우면 서버에 남는다.
 */
export async function leaveAccount(): Promise<{ ok: boolean; unlinked: boolean }> {
  const acc = await import('./web/account')
  const r = await acc.leave()
  app.user = null
  rememberUser(null)
  app.savedAt = 0
  stamp(0)
  await clearWeb()
  return r
}

/** 이 브라우저의 다른 탭에 '지웠다'를 알리는 길 */
const wiped = typeof window !== 'undefined' && 'BroadcastChannel' in window ? new BroadcastChannel('maplemvp.wiped') : null

/**
 * 북마클릿이 보내오는 것을 앱이 뜰 때부터 듣는다.
 *
 * 모달이 열려 있을 때만 들으면, 북마클릿이 띄워 준 탭은 아무것도 못 받는다.
 * 받는 동안에는 모달을 열어 진행률을 보여 주고, 다 받으면 스스로 닫는다.
 */
async function listenWeb() {
  if (wiped) wiped.onmessage = () => { void clearWeb(false) }
  const { claimTab, listen } = await import('./web/import')
  claimTab()   // 북마클릿이 이 탭을 이름으로 찾아온다
  // 이 화면에서 북마클릿을 누르면 여기를 부른다. 주소를 건드리지 않는다.
  // 창이 이미 열려 있으면 뜨는 변화가 없으므로, 다음에 누를 단추를 짚어 준다.
  // ver: 북마크 버전. 옛 북마크는 넘기지 않는다
  const openImport = (ver?: number) => {
    seenBookmark(ver ?? 2)
    app.showImport = true
    app.importPoke++
  }
  window.__mvpImport = openImport
  // 앱이 아직 안 떴을 때 북마클릿이 쓰는 길. 주소로 부르고 흔적은 지운다. 새 북마크는 '#import-3'
  const fromHash = () => {
    const m = /^#import(?:-(\d+))?$/.exec(location.hash)
    if (!m) return
    // 이 파일에도 history라는 함수가 있다. 브라우저 쪽을 또렷이 가리킨다
    window.history.replaceState(null, '', location.pathname + location.search)
    openImport(m[1] ? Number(m[1]) : undefined)
  }
  // 개발용: 콘솔에서 __mvpBmTest(2)면 옛 북마크, (3)이면 새 북마크가 들어온 것처럼 안내를 띄운다
  if (import.meta.env.DEV) (window as unknown as { __mvpBmTest: (v: number) => void }).__mvpBmTest = v => {
    seenBookmark(v)
    app.showImport = true
  }
  window.addEventListener('hashchange', fromHash)
  fromHash()
  let connVer = 2
  listen({
    onConnect: ver => {
      connVer = ver
      app.importError = ''
      app.importNote = ''
      app.importNeedShop = false
      app.progress = null
      app.importing = true
      app.showImport = true
    },
    onProgress: p => { app.progress = p },
    onRows: async (_rows, meta) => {
      app.importing = false
      app.progress = null
      // 넥슨쇼핑은 실제 내역으로 확인하지 못한 채 붙였다. 무엇이 왔는지 기록을 남겨 둔다
      // 넥슨캐시 상태값별 건수와 청약철회로 뺀 건수도 같이 남긴다(ver 3부터)
      const log = { ...(meta.shopLog ?? {}), ...(meta.cashLog ? { cash: meta.cashLog } : {}),
                    ver: meta.ver, at: new Date().toISOString() }
      const { keepImportLog } = await import('./web/api')
      keepImportLog(log)
      if (app.user) void (await import('./web/account')).sendLog(log)
      const ok = meta.shopLog?.ok === true
      app.importNeedShop = meta.ver >= 2 && !ok
      seenBookmark(meta.ver)
      app.importNote = meta.ver < 2
        ? '북마크가 예전 버전이라 넥슨쇼핑에서 산 쿠폰은 못 가져왔어요. 아래 단추를 북마크바에 다시 끌어다 놓고 한 번 더 눌러 주세요.'
        : meta.part === 'shop'
          ? (ok ? '' : '넥슨쇼핑 구매내역을 읽지 못했어요. 넥슨쇼핑에 로그인돼 있는지 확인하고 다시 눌러 주세요.')
        : !ok ? '넥슨캐시 내역은 가져왔어요. 넥슨쇼핑 메이플 상점 구매내역 화면에서 북마크를 한 번 더 누르면 쿠폰까지 들어와요.'
        : ''
      await reloadWeb()
      void pushUp()
      // 다 받았으니 바로 대시보드를 보여 준다. 알릴 게 있으면(옛 북마크 안내·새 북마크 확인 포함) 창을 그대로 둔다
      app.showImport = !!app.importNote || app.bmGuide || app.bmOk
    },
    onError: message => {
      app.importing = false
      app.progress = null
      app.importError = message
      app.showImport = true
      seenBookmark(connVer)
    },
    // 다른 탭이 계정 것을 받았을 수 있다. 효율표·계획도 같이 다시 읽는다. 안 읽으면 이 탭에 남은 옛 효율표가 다시 저장돼 덮는다
    onOther: async () => {
      ;(await import('./eff.svelte')).reloadEff()
      await (await import('./plan.svelte')).reloadPlan()
      await reloadWeb()
    },
  })
}

/**
 * 이 브라우저에 저장해 둔 것을 모두 지우고 화면을 새로 띄운다 (웹 전용).
 * 저장소만 비우면 열려 있는 화면에 남은 효율표·목표 계획이 다음에 고칠 때 통째로 다시 저장됐다(2026-12-11 문의: 초기화했는데
 * 충전 기록이 남음). 새로 띄우기 전에 밀린 저장이 끼어들 수 있어 떠날 때 한 번 더 비운다
 * 다른 탭도 화면에 옛 값을 들고 있으니 같이 비우고 새로 띄우게 한다
 */
export async function clearWeb(tell = true) {
  const { clearAll } = await import('./web/api')
  clearAll()
  if (tell) wiped?.postMessage('')
  addEventListener('pagehide', clearAll)
  location.reload()
}

export async function pcroomClear() {
  handle(await py.pcroom_clear())
}

/** 밝은 화면/어두운 화면. 색은 전부 CSS 변수를 거치므로 표시 하나만 바꾸면 된다 */
export function setTheme(t: 'dark' | 'light') {
  app.theme = t
  if (t === 'light') document.documentElement.dataset.theme = 'light'
  else delete document.documentElement.dataset.theme
}

export function toggleTheme() {
  setTheme(app.theme === 'dark' ? 'light' : 'dark')
  py.save_ui({ medal: app.medal, theme: app.theme })
}

export function toggleMedal() {
  app.medal = !app.medal
  py.save_ui({ medal: app.medal, theme: app.theme })   // 다음에 열 때도 그대로 보이게 저장
}

export function openLogin() {
  app.loginOpened = true
  py.open_login()
}

/** 로그인 안내를 닫는다. 받아둔 내역만으로 계속 볼 수 있다 */
export function dismissLogin() {
  app.loginOpened = false
  app.overlay = null
  py.hide_login()
}

export function showLogin() {
  app.overlay = 'login'
}

export const win = {
  minimize: () => py?.minimize(),
  maximize: async () => { app.maximized = await py.toggle_maximize() },
  close: () => py?.close(),
  resize: (edge: string) => py?.start_resize(edge),
}

// 시뮬레이션은 브라우저 안에서 바로 계산한다 (예전에는 파이썬까지 다녀왔다)
function requestSim(v: number) {
  if (base) app.sim = simCalc(base, v)
}

export function setExtra(v: number, animate = false) {
  app.previewTier = null   // 실제 데이터를 건드리면 미리보기는 끈다
  v = Math.max(0, Math.min(MAX_EXTRA, Math.round(v / 1000) * 1000))
  app.simTarget = v
  if (!animate || REDUCED) {
    app.simBusy = false
    app.extra = v
    requestSim(v)
    return
  }
  app.simBusy = true
  const o = { v: app.extra }
  gsap.to(o, {
    v, duration: 0.6, ease: 'power3.out', overwrite: true,
    onUpdate: () => { app.extra = Math.round(o.v / 1000) * 1000; requestSim(app.extra) },
    onComplete: () => { app.simBusy = false },
  })
}

export const MAX_EXTRA = 3_000_000
