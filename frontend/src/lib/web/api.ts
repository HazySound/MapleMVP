/**
 * 브라우저에서 돌 때의 구현. exe의 파이썬 자리를 대신한다.
 *
 * 웹은 넥슨을 긁을 수 없다 — 브라우저는 남의 도메인 응답을 읽지 못한다.
 * 그래서 결제내역이 없고, 인게임 툴팁에서 읽은 주차별 금액이 곧 13주 금액이 된다.
 * (exe에서는 그 숫자가 '수집한 결제 + PC방'이라 차이만 보정으로 저장한다.)
 *
 * 저장은 이 브라우저에만 남는다. 서버로 가는 것은 없다.
 */
import type { PyApi } from '../api'
import type { ExportResult, HistoryPage, PcRoomScan, PlanInput, Raw, Row } from '../types'
import { weekStart } from '../core/mvp'
import { META } from '../core/pcroom'
import type { ScanResult } from '../core/ocr'
import type { ScanDone, ScanJob } from './ocr.worker'

const KEY = {
  rows: 'maplemvp.rows',
  pcroom: 'maplemvp.pcroom',
  // 보정값을 고친 시각(주차별). 기기가 둘일 때 나중에 고친 쪽이 이기게 하려면
  // 값만으로는 알 수 없다. 값은 그대로 두고 시각만 옆에 따로 적어 둔다.
  pcroomAt: 'maplemvp.pcroomAt',
  ui: 'maplemvp.ui',
  plan: 'maplemvp.plan',
  // 이 기기 것을 지웠다는 표시. 지운 뒤 로그인하기 전에 효율표를 열기만 해도 새 값이 '나중에 고친 것'이 되어
  // 계정 효율표를 덮었다(2026-12-14). 표시가 있으면 첫 로그인 때 효율표·계획은 계정 것을 받는다
  cleared: 'maplemvp.cleared',
}

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback   // 사생활 보호 모드 등에서 막힐 수 있다
  }
}

function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* 저장이 막혀도 이번 세션 동안은 쓸 수 있게 둔다 */
  }
}

/**
 * 북마클릿이 보내온 구매내역을 저장한다.
 * 같은 날 같은 아이템을 여러 번 사는 일이 흔해서(솔 에르다 10,000원 4건 같은),
 * 중복은 넥슨이 주는 결제 고유번호로만 거른다. 번호가 없으면 그냥 남긴다.
 *
 * '마지막 동기화'는 넥슨에서 구매내역을 새로 가져온 때다. 계정에서 받아 합칠 때(fresh=false)는
 * 찍지 않는다. 찍으면 로그인한 채로 접속할 때마다 동기화 시각이 접속 시각으로 바뀐다
 */
export function saveRows(rows: Row[], fresh = true): void {
  const before = load<Row[]>(KEY.rows, [])
  const had = new Set(before.map(r => r.id).filter(Boolean))
  // 인게임에 맞춰 날짜를 옮겨 둔 쿠폰은 다시 가져와도 옮긴 쪽을 남긴다. 산 날로 돌아가면 또 어긋난다
  const moved = new Set(before.filter(r => r.bought && r.id).map(r => r.id))
  // 청약철회로 지운 줄은 어느 쪽에서 왔든 이긴다. 옛 줄을 든 기기와 합쳐도 되살아나지 않게
  const gone = new Map<string, Row>()
  for (const r of [...rows, ...before]) if (r.gone && r.id && !gone.has(r.id)) gone.set(r.id, r)
  const seen = new Set<string>()
  const merged: Row[] = []
  // 다만 넥슨쇼핑 쿠폰함에서 등록한 날을 알아 온 것(bought가 붙어 옴)은 그쪽이 더 정확하다
  for (const r of [...rows.filter(r => !r.id || !moved.has(r.id) || r.bought), ...before]) {
    if (r.id) {
      if (seen.has(r.id)) continue
      seen.add(r.id)
    }
    merged.push(r.id && gone.get(r.id) || r)
  }
  merged.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  save(KEY.rows, merged)
  if (fresh) {
    save('maplemvp.syncedAt', new Date().toISOString())
    // 계정에서 합칠 때는 하지 않는다. 그 기기가 이미 뺀 보정값이 같이 내려온다
    const moves = settleLate(rows.filter(r => r.id && !had.has(r.id) && !gone.has(r.id)))
    if (moves.size) moveRows(moves)
  }
}

/** 청약철회로 지운 줄을 뺀 것. 계산·구매내역 창은 이것만 본다 */
export const live = (rows: Row[]): Row[] => rows.filter(r => !r.gone)

/**
 * 청약철회한 결제를 지운다(북마클릿이 '철회' 줄과 결제번호로 짝지어 보낸 것).
 *
 * 저장해 둔 줄은 0원짜리 표시(gone)로 바꾼다. 한 번도 가져온 적 없는 결제도 표시를 남긴다.
 * 다른 기기가 그 줄을 들고 있다가 합칠 때 지우려면 필요하다.
 *
 * 보정값: 인게임 금액 맞추기는 '그 주 인게임 − 그때 수집한 결제'다. 철회한 뒤에 맞췄다면 인게임은 이미
 * 빠졌는데 이 결제는 수집에 들어 있어서, 그만큼 보정값이 내려가 있다. 결제를 빼면 두 번 빠지므로 되돌린다.
 * 철회 전에 맞췄으면 그때 인게임에 들어 있던 돈이라 그대로 둔다. 같은 날은 앞뒤를 가를 수 없어서
 * 보정값이 음수일 때만(수집이 인게임보다 많았다 = 철회가 이미 빠진 상태) 되돌린다.
 */
export function withdraw(list: Row[]): void {
  if (!list.length) return
  const rows = load<Row[]>(KEY.rows, [])
  const byId = new Map(rows.map((r, i) => [r.id, i] as const))
  const pc = load<Record<string, number>>(KEY.pcroom, {})
  const at = load<Record<string, number>>(KEY.pcroomAt, {})
  const kst = (t: number) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10)
  const now = Date.now()
  let fixed = false
  let changed = false
  for (const w of list) {
    if (!w.id) continue
    const i = byId.get(w.id)
    const old = i == null ? null : rows[i]
    if (old?.gone) continue
    const price = old ? old.price : w.price
    const tomb: Row = { date: old?.date ?? w.date, item: old?.item ?? w.item, price: 0, id: w.id,
                        gone: true, was: price, ...(w.on ? { on: w.on } : {}) }
    if (i == null) rows.push(tomb)
    else rows[i] = tomb
    changed = true
    // 저장돼 있던(=계산에 들어가 있던) 줄만 보정값에 흔적이 있다
    if (!old || !price) continue
    const wk = weekStart(old.date)
    if (!(wk in pc) || pc[META.unknown + wk] || !at[wk]) continue
    const day = kst(at[wk])
    const after = w.on ? (day > w.on || (day === w.on && pc[wk] < 0)) : pc[wk] < 0
    if (!after) continue
    pc[wk] += price
    if (pc[META.gapMax + wk] != null) pc[META.gapMax + wk] += price
    at[wk] = now
    fixed = true
  }
  if (!changed) return
  rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  save(KEY.rows, rows)
  if (fixed) {
    save(KEY.pcroom, pc)
    save(KEY.pcroomAt, at)
  }
}

/** 결제의 날짜를 옮긴다(인게임이 센 주로). 원래 날은 bought에 남긴다 */
export function moveRows(moves: Map<string, string>): void {
  if (!moves.size) return
  const rows = load<Row[]>(KEY.rows, []).map(r => {
    const to = r.id ? moves.get(r.id) : undefined
    return to && to !== r.date ? { ...r, bought: r.bought ?? r.date, date: to } : r
  })
  rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  save(KEY.rows, rows)
}

/**
 * 뒤늦게 알게 된 결제를 보정값에서 뺀다.
 *
 * 보정값은 '그 주 인게임 − 그때까지 수집한 결제'라서, 스캔할 때 몰랐던 결제(넥슨쇼핑 쿠폰 등)는
 * 이미 보정값 안에 들어 있다. 그 결제를 나중에 가져오면 같은 돈을 두 번 센다. 그만큼 빼 준다.
 *
 * 쿠폰은 산 주가 아니라 등록한 주에 게임에 들어간다. 그래서 산 주에 뺄 것이 없으면 뒤쪽 주들에서
 * 찾는다. 차액이 쿠폰 금액과 딱 맞는 주, 없으면 그 금액이 들어갈 자리가 있는 가장 가까운 주다.
 * 그 주로 옮겨 가면 결제 날짜도 그리로 옮긴다(돌려주는 값). 그래야 주별 금액이 인게임과 같다.
 *
 * 스캔한 날부터 산 것은 빼지 않는다. 그건 스캔 뒤에 인게임에도 새로 더해진 돈이다.
 * 같은 날은 앞뒤를 가를 수 없어 빼지 않는다. 틀렸으면 다시 스캔하면 바로잡힌다.
 */
export function settleLate(fresh: Row[]): Map<string, string> {
  const moves = new Map<string, string>()
  if (!fresh.length) return moves
  const pc = load<Record<string, number>>(KEY.pcroom, {})
  const at = load<Record<string, number>>(KEY.pcroomAt, {})
  const kst = (t: number) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10)
  const now = Date.now()
  let changed = false
  // 보정해 둔 주(오래된 주부터). 부가 정보 키가 아닌 날짜 키만
  const weeks = () => Object.keys(pc).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort()
  for (const r of [...fresh].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    const w = weekStart(r.date)
    const room = weeks().filter(j => j >= w && !pc[META.unknown + j] && at[j] && r.date < kst(at[j]) && pc[j] > 0)
    const j = room.find(j => pc[j] === r.price) ?? room.find(j => pc[j] >= r.price) ?? (room.includes(w) ? w : undefined)
    if (!j) continue
    const cut = Math.min(pc[j], r.price)
    pc[j] -= cut
    for (const m of [META.gapMax, META.pcMin, META.pcMax]) {
      if (pc[m + j] != null) pc[m + j] = Math.max(0, pc[m + j] - cut)
    }
    at[j] = now
    changed = true
    if (j !== w && cut === r.price && r.id) moves.set(r.id, j)
  }
  if (!changed) return moves
  save(KEY.pcroom, pc)
  save(KEY.pcroomAt, at)
  return moves
}

/**
 * 가져오기 진단 기록. 넥슨쇼핑은 실제 내역으로 확인하지 못하고 붙였기 때문에,
 * 무엇이 왔는지 이 브라우저에도 최근 몇 개를 남긴다(계정에는 account.sendLog로 따로 보낸다).
 */
export function keepImportLog(log: Record<string, unknown>): void {
  save('maplemvp.importLog', [log, ...load<unknown[]>('maplemvp.importLog', [])].slice(0, 5))
}

/**
 * 계정에서 받아 온 것을 이 브라우저에 합친다.
 *
 * 구매내역은 넥슨 결제번호가 붙어 있어 그냥 합치면 된다(중복은 saveRows가 거른다).
 * 어느 기기에서 로그인하든 결과가 합집합이라, 먼저 모은 쪽의 것이 사라질 일이 없다.
 *
 * 보정값은 다르다. '몇째 주 얼마'라서 같은 주를 양쪽이 다르게 들고 있을 수 있다.
 * 그때는 나중에 고친 쪽을 남긴다. 시각을 모르는 옛 값은 0으로 쳐서, 시각이 적힌
 * 쪽이 있으면 그쪽이 이긴다.
 */
export function mergeVault(rows: Row[], v: VaultIn): void {
  const mine = load<Record<string, number>>(KEY.pcroom, {})
  const mineAt = load<Record<string, number>>(KEY.pcroomAt, {})
  const theirsAt = v.pcroomAt ?? {}
  for (const [week, amount] of Object.entries(v.pcroom ?? {})) {
    const when = theirsAt[week] ?? 0
    if (week in mine && when <= (mineAt[week] ?? 0)) continue
    mine[week] = amount
    mineAt[week] = when
  }
  save(KEY.pcroom, mine)
  save(KEY.pcroomAt, mineAt)

  const seen = load<string | null>('maplemvp.syncedAt', null)
  if (v.syncedAt && (!seen || v.syncedAt > seen)) save('maplemvp.syncedAt', v.syncedAt)

  // 효율표 입력값: 나중에 고친 쪽을 남긴다. 이 브라우저에 아예 없으면 계정 것을 받는다
  const cleared = load<boolean>(KEY.cleared, false)
  const mineEff = load<unknown>('maplemvp.eff', null)
  if (v.eff && (cleared || !mineEff || (v.effAt ?? 0) > load<number>('maplemvp.effAt', 0))) {
    save('maplemvp.eff', v.eff)
    save('maplemvp.effAt', v.effAt)
  }
  // 목표 계획도 같은 규칙이다
  const minePlan = load<Record<string, unknown>>(KEY.plan, {})
  if (v.plan && (cleared || !Object.keys(minePlan).length || (v.planAt ?? 0) > load<number>(`${KEY.plan}At`, 0))) {
    save(KEY.plan, v.plan)
    save(`${KEY.plan}At`, v.planAt)
  }
  if (cleared) save(KEY.cleared, false)
  // 맨 나중에: 다른 탭은 구매내역이 바뀐 것을 보고 전부 다시 읽는다. 먼저 저장하면 그 탭이 옛 효율표를 읽고 다시 저장해 덮었다
  if (rows.length) saveRows(rows, false)
}

interface VaultIn {
  pcroom: Record<string, number>
  pcroomAt?: Record<string, number>
  syncedAt: string | null
  eff?: unknown
  effAt?: number
  plan?: unknown
  planAt?: number
}

/** 지금 이 브라우저가 들고 있는 것 전부. 계정에 올릴 때 쓴다 */
export function snapshot() {
  return {
    rows: load<Row[]>(KEY.rows, []),
    pcroom: load<Record<string, number>>(KEY.pcroom, {}),
    pcroomAt: load<Record<string, number>>(KEY.pcroomAt, {}),
    syncedAt: load<string | null>('maplemvp.syncedAt', null),
    eff: load<unknown>('maplemvp.eff', null) ?? undefined,
    effAt: load<number>('maplemvp.effAt', 0),
    plan: load<unknown>(KEY.plan, null) ?? undefined,
    planAt: load<number>(`${KEY.plan}At`, 0),
  }
}

export function clearRows(): void {
  save(KEY.rows, [])
}

/** 이 브라우저에 저장해 둔 것을 전부 지운다. 서버에는 애초에 아무것도 없다. */
export function clearAll(): void {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('maplemvp.')) localStorage.removeItem(k)
    save(KEY.cleared, true)
  } catch { /* 저장이 막혀 있으면 지울 것도 없다 */ }
}

export const isWeb = () => import.meta.env.VITE_TARGET === 'web' || !window.pywebview

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('이미지 형식을 알 수 없어요'))
    img.src = src
  })
}

/** 검색어와 기간으로 고른다. 날짜는 YYYY-MM-DD라 글자 그대로 견주면 된다 */
export function pick(rows: Row[], q: string, start: string, end: string): Row[] {
  const needle = q.trim().toLowerCase()
  return rows.filter(r =>
    (!start || r.date >= start) &&
    (!end || r.date <= end) &&
    (!needle || r.item.toLowerCase().includes(needle)))
}

/**
 * 날짜·이름·금액으로 줄을 세운다.
 *
 * 값이 같을 때 무엇을 먼저 둘지까지 exe(app/api.py의 _filter)와 맞춘다.
 * 거기서는 (금액, 날짜) 같은 짝으로 세우고 뒤집기를 짝 전체에 건다.
 * 그래서 내림차순이면 뒤에 붙는 기준도 같이 뒤집힌다.
 */
export function sortRows(rows: Row[], sort: string, desc: boolean): Row[] {
  const txt = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  const keyed: Record<string, (a: Row, b: Row) => number> = {
    date: (a, b) => txt(a.date, b.date) || txt(a.item, b.item),
    item: (a, b) => txt(a.item, b.item) || txt(a.date, b.date),
    price: (a, b) => a.price - b.price || txt(a.date, b.date),
  }
  const cmp = keyed[sort] ?? keyed.date
  return [...rows].sort((a, b) => cmp(a, b) * (desc ? -1 : 1))
}

function raw(): Raw {
  return {
    status: 'ok',
    loggedOut: false,
    message: null,
    syncedAt: load<string | null>('maplemvp.syncedAt', null),
    demo: false,
    rows: live(load<Row[]>(KEY.rows, [])),
    pcroom: load<Record<string, number>>(KEY.pcroom, {}),
    fixedAt: Math.max(0, ...Object.values(load<Record<string, number>>(KEY.pcroomAt, {}))),
  }
}

/** 브라우저에서는 넥슨 수집도, 창 조작도 없다. 자리만 맞춰 둔다. */
/** 캡처 한 장을 워커에서 읽는다. 다 읽으면 워커를 닫는다 */
function scanInWorker(data: ArrayBuffer, width: number, height: number, fallbackScale: number): Promise<ScanResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./ocr.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<ScanDone>) => { worker.terminate(); const { id: _, ...r } = e.data; resolve(r) }
    worker.onerror = e => { worker.terminate(); reject(e.message) }
    const msg: ScanJob = { id: 1, data, width, height, fallbackScale, net: 'always' }
    worker.postMessage(msg, [data])
  })
}

export const webApi: PyApi = {
  async get_state() { return raw() },
  async refresh() { return raw() },

  async pcroom_scan(dataUrl, scale) {
    // exe에서는 파이썬이 하던 일을 여기서는 canvas가 한다. 결과 모양은 같다.
    if (!dataUrl) {
      return { ok: false, readings: [], amounts: [], scale: 1,
               message: '이미지를 붙여넣거나 끌어다 놓아 주세요. (브라우저는 클립보드를 마음대로 볼 수 없어요)' }
    }
    try {
      const img = await loadImage(dataUrl)
      const cv = document.createElement('canvas')
      cv.width = img.width
      cv.height = img.height
      const ctx = cv.getContext('2d', { willReadFrequently: true })!
      ctx.drawImage(img, 0, 0)
      const px = ctx.getImageData(0, 0, cv.width, cv.height)
      // 새 판독기까지 같이 돌리면 1~2초 걸린다. 화면이 멈추지 않게 화면공유처럼 따로 띄운 작업(워커)에서 읽는다
      const r = await scanInWorker(px.data.buffer as ArrayBuffer, cv.width, cv.height, scale || 0)
      const ok = !!(r.table || r.readings.length || r.amounts.length)
      return { ok, ...r, size: `${cv.width}x${cv.height}`,
               message: ok ? '' : 'MVP 주차별 표를 찾지 못했어요. 등급 게이지에 마우스를 올려 표를 띄운 채로 찍어 주세요.' }
    } catch (e) {
      return { ok: false, readings: [], amounts: [], scale: 1, message: `이미지를 읽지 못했어요. ${e}` }
    }
  },

  async pcroom_save(weeks) {
    save(KEY.pcroom, { ...load<Record<string, number>>(KEY.pcroom, {}), ...weeks })
    // 고친 주에만 지금 시각을 찍는다. 다른 기기와 어긋났을 때 이쪽이 이긴다
    const now = Date.now()
    const at = load<Record<string, number>>(KEY.pcroomAt, {})
    for (const week of Object.keys(weeks)) at[week] = now
    save(KEY.pcroomAt, at)
    // 동기화 시각은 넥슨 구매내역을 가져온 때다. PC방 보정을 저장했다고 바꾸면 '방금 동기화됨'이 거짓말이 된다
    return raw()
  },

  async pcroom_clear() {
    // 지운 것도 '지금 정한 것'이다. 시각을 남겨야 옛 값이 다시 내려와 되살아나지 않는다
    const now = Date.now()
    const at: Record<string, number> = {}
    for (const week of Object.keys(load<Record<string, number>>(KEY.pcroom, {}))) at[week] = now
    save(KEY.pcroom, {})
    save(KEY.pcroomAt, at)
    return raw()
  },

  async get_ui() { return load(KEY.ui, {}) },
  async save_ui(data) { save(KEY.ui, data) },
  async get_plan() { return load<Partial<PlanInput>>(KEY.plan, {}) },
  /*
   * 저절로 다시 짠 것(auto)은 고친 시각을 그대로 둔다. 시각을 새로 찍으면 오래 안 연 기기가 지난 계획을 다시 짠 것이
   * 계정의 진짜 계획보다 '나중에 고친 것'이 되어 덮어썼다(2026-10-17 사용자: 이번 주 20만 → 25만)
   */
  async save_plan(p, auto) { save(KEY.plan, p); if (!auto) save(`${KEY.plan}At`, Date.now()) },

  async history(page, size, q, start, end, sort, desc) {
    const all = live(load<Row[]>(KEY.rows, []))
    const rows = sortRows(pick(all, q, start, end), sort, desc)
    // 보관 범위는 걸러낸 것이 아니라 전체 기준이다. 필터를 좁힐 때마다
    // 연도 드롭다운이 줄어들면 고르던 해가 사라진다
    const dates = all.map(r => r.date).sort()
    return {
      rows: rows.slice((page - 1) * size, page * size),
      total: rows.length, sum: rows.reduce((a, r) => a + r.price, 0),
      page, pages: Math.max(1, Math.ceil(rows.length / size)),
      allTotal: all.length,
      first: dates[0] ?? '',
      last: dates[dates.length - 1] ?? '',
      archived: true,
    } as HistoryPage
  },

  async export_history(q, start, end, sort, desc) {
    const rows = sortRows(pick(live(load<Row[]>(KEY.rows, [])), q, start, end), sort, desc)
    if (!rows.length) return { error: '내보낼 내역이 없어요.' } as ExportResult
    // 엑셀 만드는 코드는 이 단추를 누를 때만 있으면 된다. 첫 화면에서는 비워 둔다
    const { buildXlsx } = await import('./xlsx')
    // 브라우저는 어디에 둘지 묻지 못한다. 받는 폴더로 바로 내려간다
    const name = `메이플_구매내역_${new Date().toISOString().slice(0, 10)}.xlsx`
    const url = URL.createObjectURL(buildXlsx(rows))
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
    return { name, count: rows.length } as ExportResult
  },

  async open_login() {},
  async hide_login() {},
  async minimize() {},
  async toggle_maximize() { return false },
  async is_maximized() { return false },
  async close() {},
  async start_resize() {},
}
