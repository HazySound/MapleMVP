import { beforeEach, expect, it, vi } from 'vitest'
// clearAll이 Object.keys(localStorage)로 훑으므로 값은 속성으로 둔다
const store: Record<string, any> = Object.create({
  getItem(k: string) { return Object.hasOwn(store, k) ? store[k] : null },
  setItem(k: string, v: string) { store[k] = v },
  removeItem(k: string) { delete store[k] },
})
vi.stubGlobal('localStorage', store)
import { clearAll, mergeVault } from './api'
const put = (k: string, v: unknown) => { store['maplemvp.' + k] = JSON.stringify(v) }
const um = () => JSON.parse(store['maplemvp.eff']).um
const acct = { pcroom: {}, syncedAt: null, eff: { um: 1400 }, effAt: 100, plan: { target: 'black' }, planAt: 100 }
beforeEach(() => { for (const k of Object.keys(store)) delete store[k] })

it('지운 뒤 로그인하면 계정 효율표·계획이 돌아오고, 그다음부터는 전처럼 나중에 고친 쪽이 이긴다 (2026-12-14)', () => {
  put('eff', { um: 1 }); clearAll()
  expect(store['maplemvp.eff']).toBeUndefined()
  put('eff', { um: 0 }); put('effAt', 200); put('plan', { target: 'bronze' }); put('planAt', 200)
  mergeVault([], acct)
  expect([um(), JSON.parse(store['maplemvp.plan']).target]).toEqual([1400, 'black'])
  put('eff', { um: 1500 }); put('effAt', 300)
  mergeVault([], acct)
  expect(um()).toBe(1500)
})
