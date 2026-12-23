// saveEff가 window 타이머를 쓴다. 저장은 안 일어나게 막아 둔다
;(globalThis as any).window = { setTimeout: () => 0 }
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cashFlow, eff, holdOf, ledgerOf, loseRows, removeCharge, setCashNow, setKept, setUse, setWeekCharge, undoSale, type Charge } from './eff.svelte'

const W = '2026-12-10'
const ch = (id: string, key: string, cash: number, month: string): Charge => ({ id, key, name: key, off: 7, cash, month })
const left = (rows: any[] = []) => cashFlow(rows, W)!.left

vi.useFakeTimers({ now: new Date('2026-12-11T03:00:00Z') })
afterAll(() => { vi.useRealTimers() })

describe('지금 캐시 잔액을 충전 기록보다 적게 적기 (2026-12-11 문의)', () => {
  beforeEach(() => {
    Object.assign(eff, { balance: 0, cashOut: {}, cashIn: {}, cashNow: undefined, outside: {}, charges: {
      '2026-10-29': [ch('a', 'culture', 200_000, '2026-10'), ch('b', 'book', 200_000, '2026-10')],
      '2026-11-12': [ch('c', 'culture', 200_000, '2026-11'), ch('d', 'book', 200_000, '2026-11')],
    } })
  })

  it('구매내역 없이 충전 기록만 80만이어도 0·다른 값으로 고쳐지고 다시 올라간다', () => {
    expect(left()).toBe(800_000)
    for (const v of [0, 50_000, 0, 800_000, 900_000, 30_000]) { setCashNow([], W, v); expect(left()).toBe(v) }
  })

  it('기록보다 더 쓴 몫은 0원, 잔액을 고쳐도 지난 주 시작 잔액은 그대로 (2026-12-22 다른 게임 잔액으로 산 주)', () => {
    const rows = [{ date: '2026-12-11', item: 'x', price: 801_212 }]
    const before = cashFlow(rows, W)!
    expect(before.weeks[W].short).toBe(1_212)
    const won = Object.values(before.weeks).reduce((a, w) => a + w.usedWon, 0)
    expect(won).toBeCloseTo(800_000 * 0.93)
    for (const v of [100, 1, 300, 5_000, 0]) {
      setCashNow(rows, W, v)
      const f = cashFlow(rows, W)!
      expect(f.left).toBe(v)
      expect(eff.balance).toBe(0)
      expect(f.leftWon).toBe(0)
      expect(Object.values(f.weeks).reduce((a, w) => a + w.usedWon, 0)).toBeCloseTo(won)
    }
  })

  it('잔액을 적은 뒤에 적은 충전은 그대로 더하고, 그 뒤에 산 것만 뺀다 (2026-12-23 사용자: 798 + 20만 = 200,798)', () => {
    // 12/11 11:00(KST) 구매 801,212(기록 80만) → 1,212 모자람. 12/11 12:00(지금)에 798을 적는다
    const rows: any[] = [{ date: '2026-12-11', item: 'x', price: 801_212, id: '05202612111100000000000001' }]
    expect(left(rows)).toBe(0)
    setCashNow(rows, W, 798)
    vi.advanceTimersByTime(60_000)
    setWeekCharge('book', 200_000)
    expect(left(rows)).toBe(200_798)
    // 적기 전에 산 것을 나중에 불러와도 두 번 빠지지 않고, 적은 뒤에 산 것만 빠진다
    rows.push({ date: '2026-12-11', item: 'y', price: 500, id: '05202612111130000000000001' })
    expect(left(rows)).toBe(200_798)
    rows.push({ date: '2026-12-11', item: 'z', price: 5_900, id: '05202612111203000000000001' })
    expect(left(rows)).toBe(194_898)
    // 적은 뒤에 한 충전을 지우면 그만큼 빠진다(5,900이 모자라 0)
    setWeekCharge('book', 0)
    expect(left(rows)).toBe(0)
  })

  it('처음 잔액은 0원으로 센다 (2026-12-22)', () => {
    eff.balance = 50_000
    const f = cashFlow([{ date: '2026-10-30', item: 'x', price: 50_000 }], W)!
    expect(f.weeks['2026-10-29'].usedWon).toBe(0)
  })

  it('고친 뒤에 한 충전은 그대로 더해진다', () => {
    setCashNow([], W, 0)
    setWeekCharge('culture', 200_000)
    expect(left()).toBe(200_000)
  })

  it('나중에 구매내역을 불러와도 두 번 빠지지 않는다', () => {
    setCashNow([], W, 0)
    const rows = [{ date: '2026-10-30', item: 'x', price: 400_000 }, { date: '2026-11-13', item: 'x', price: 400_000 }]
    setWeekCharge('culture', 200_000)
    expect(left(rows)).toBe(200_000)
    expect(cashFlow(rows, W)!.weeks[W].out).toBe(0)
  })

  it('겹쳐 적은 충전을 지워도 적은 잔액은 그대로다', () => {
    setCashNow([], W, 300_000)
    removeCharge('2026-10-29', 'a'); removeCharge('2026-10-29', 'b')
    expect(left()).toBe(300_000)
  })
})

describe('보관함에서 일부만 사용·소멸 (2026-12-14 사용자)', () => {
  const rows = Array.from({ length: 4 }, (_, i) => ({ id: `r${i}`, date: '2026-12-10', item: '플래티넘 카르마의 가위', price: 5_900 }))
  const P = { items: [{ id: 'karma', name: '플래티넘 카르마의 가위', set: 1, cash: 5_900, price: 3 }], um: 1000, mk: 0, giftRate: 0, fee: 0, creditPer: 0 }
  it('사용은 쓴 돈에서도 빠지고, 소멸은 쓴 돈은 남고 회수만 0원. 되돌리면 처음 값', () => {
    const keys = rows.map(r => r.id)
    Object.assign(eff, { balance: 0, cashOut: {}, charges: {}, tags: Object.fromEntries(keys.map(k => [k, 'sell'])), kept: {}, sold: {}, creditBuys: {}, creditFrom: W })
    eff.snaps = { [W]: { at: 0, prices: structuredClone(P), fund: { cards: [], methods: [], barcodeOn: false, barcodeWant: null, plainOn: true, nexonLast: false } } } as any
    setKept(keys, true)
    const base = ledgerOf(rows, W, 0, null)
    const per = base.back / 4
    expect(per).toBeGreaterThan(0)
    loseRows(['r0'])
    let L = ledgerOf(rows, W, 0, null), H = holdOf(rows, 0, null)
    expect([L.cost, L.back, L.sales]).toEqual([base.cost, per * 3, base.sales - 1])
    expect(H.lots[0].rows).toEqual(['r1', 'r2', 'r3'])
    expect(H.sales[0].gone).toBe(true)
    setUse(['r1'], 'none')
    L = ledgerOf(rows, W, 0, null); H = holdOf(rows, 0, null)
    expect([Math.round(L.cost), L.back]).toEqual([Math.round(base.cost * 3 / 4), per * 2])
    expect(H.used[0].rows).toEqual(['r1'])
    undoSale(['r0']); setUse(['r1'], 'sell')
    L = ledgerOf(rows, W, 0, null); H = holdOf(rows, 0, null)
    expect([L.cost, L.back, H.lots[0].rows.length, H.used.length]).toEqual([base.cost, base.back, 4, 0])
  })
})
