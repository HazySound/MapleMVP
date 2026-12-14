<script lang="ts">
  /**
   * 데이터 지우기 확인(2026-12-14 사용자). local: 가져오기 창 '로컬 데이터 삭제'(로그인 전에만), all: 계정 메뉴 '내 데이터 지우기'
   */
  import { app, clearWeb, wipeAll } from '../store.svelte'

  const all = $derived(app.showReset === 'all')
  let busy = $state(false)
  let fail = $state(false)
  const close = () => { if (!busy) app.showReset = '' }

  async function go() {
    busy = true
    fail = false
    // 지웠으면 화면이 처음 상태로 새로 뜬다. 그때까지 단추를 막아 둔다
    if (!all) await clearWeb()
    else if (!await wipeAll()) { fail = true; busy = false }
  }
</script>

<div class="back" role="presentation" onclick={e => e.target === e.currentTarget && close()}>
  <div class="sheet" role="alertdialog" aria-label={all ? '내 데이터 지우기' : '로컬 데이터 삭제'}>
    <h2>{all ? '내 데이터를 모두 지울까요?' : '로컬 데이터를 삭제할까요?'}</h2>
    <p><b>{all ? '계정과 이 기기의 모든 데이터가 삭제되고 초기 상태로 돌아가요. 되돌릴 수 없어요.'
      : '이 브라우저의 모든 데이터가 삭제되고 초기 상태로 돌아가요. 되돌릴 수 없어요.'}</b></p>
    <ul>
      <li>구매내역 · PC방 보정값 · 목표 계획</li>
      <li>효율표 전체 (시세 · 캐시 잔액 · 충전 내역 · 보관함)</li>
    </ul>
    {#if all}
      <p>로그인, 닉네임, 문의 글은 그대로예요. 다른 기기에서도 쓰고 있다면 그 기기에서도 지워 주세요. 안 하면 그 기기에 남은 데이터가 다시 올라올 수 있어요.</p>
    {:else}
      <p>예전에 로그인해서 계정에 저장한 데이터는 지워지지 않아요. 로그인하면 다시 돌아와요.</p>
    {/if}
    {#if fail}<p class="bad" role="alert">지우지 못했어요. 지워진 것은 없어요. 잠시 뒤 다시 시도해 주세요.</p>{/if}
    <div class="acts">
      <button onclick={close} disabled={busy}>취소</button>
      <button class="del" onclick={go} disabled={busy}>{busy ? '지우는 중…' : '모두 삭제'}</button>
    </div>
  </div>
</div>

<svelte:window onkeydown={e => e.key === 'Escape' && close()} />

<style>
  .back {
    position: absolute; inset: 52px 0 0 0; z-index: 70;
    display: grid; place-items: center; padding: 20px;
    background: color-mix(in oklab, var(--color-scrim) 72%, transparent); backdrop-filter: blur(8px);
  }
  .sheet {
    width: min(420px, 100%); max-height: 100%; overflow-y: auto; display: grid; gap: 12px; padding: 22px;
    border-radius: 16px; border: 1px solid var(--color-line2); background: var(--color-panel);
    font-size: 13px; line-height: 1.65; color: var(--color-tx2);
  }
  h2 { margin: 0; font-size: 17px; font-weight: 700; color: var(--color-tx); }
  p { margin: 0; }
  b { color: var(--color-tx); }
  ul { margin: 0; padding: 10px 12px 10px 28px; list-style: disc; border-radius: 10px; background: var(--color-bg2); border: 1px solid var(--color-line); }
  .bad { color: var(--color-bad); }
  .acts { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 4px; }
  button { appearance: none; cursor: pointer; font: inherit; font-weight: 600; padding: 8px 14px; border-radius: 10px; border: 1px solid var(--color-line); background: var(--color-bg2); color: var(--color-tx); }
  button:disabled { opacity: .5; cursor: default; }
  .del { background: #d02f4b; border-color: #d02f4b; color: #fff; }
</style>
