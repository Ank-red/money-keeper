<script lang="ts">
  import { settingsState } from "../../states/settingsState.svelte";

  let unlockPin = $state("");
  let unlockError = $state<string | null>(null);
  let menuError = $state<string | null>(null);

  const sortedItems = $derived(
    [...settingsState.menuLayout.items].sort(
      (a, b) => a.sortOrder - b.sortOrder,
    ),
  );

  const handleUnlockMenuEdit = async (event: SubmitEvent) => {
    event.preventDefault();
    unlockError = null;
    const ok = await settingsState.unlockMenuEditing(unlockPin);
    if (ok) {
      unlockPin = "";
    } else {
      const remaining = settingsState.getPinLockoutRemainingSeconds();
      unlockError =
        remaining > 0
          ? `連続失敗により一時ロック中です（残り ${remaining} 秒）。`
          : "暗証番号が一致しません。";
    }
  };

  const handlePinLockToggle = async (event: Event) => {
    menuError = null;
    const target = event.currentTarget as HTMLInputElement;
    try {
      await settingsState.setMenuEditPinLock(target.checked);
    } catch (err) {
      target.checked = settingsState.menuLayout.lockMenuEditingWithPin;
      menuError =
        err instanceof Error ? err.message : "設定の変更に失敗しました。";
    }
  };
</script>

<article class="no-margin settings-section">
  <div class="row wrap no-margin">
    <h5 class="max no-margin">メニューレイアウト</h5>
    {#if settingsState.hasPinConfigured}
      <label class="switch">
        <input
          type="checkbox"
          checked={settingsState.menuLayout.lockMenuEditingWithPin}
          onchange={(e) => void handlePinLockToggle(e)}
        />
        <span>暗証番号でメニュー編集を保護</span>
      </label>
    {/if}
  </div>
  <hr class="medium" />

  {#if menuError}
    <p class="error-text no-margin" role="alert">{menuError}</p>
  {/if}

  {#if settingsState.isMenuEditingLocked}
    <article class="fill no-margin">
      <p class="no-margin bold">
        メニューレイアウトの変更は暗証番号（PIN）でロックされています。
      </p>
      <form
        class="row wrap no-margin unlock-form"
        onsubmit={(e) => void handleUnlockMenuEdit(e)}
      >
        <div class="field label border no-margin max">
          <input
            type="password"
            id="menu-unlock-pin"
            bind:value={unlockPin}
            placeholder=" "
          />
          <label for="menu-unlock-pin" class:active={unlockPin.length > 0}>
            暗証番号（PIN）
          </label>
        </div>
        <button type="submit" class="primary">
          <i aria-hidden="true">lock_open</i>
          <span>編集を解除</span>
        </button>
      </form>
      {#if unlockError}
        <p class="error-text no-margin small-text">{unlockError}</p>
      {/if}
    </article>
  {:else}
    {#if settingsState.hasPinConfigured && settingsState.menuLayout.lockMenuEditingWithPin}
      <div class="row no-margin">
        <span class="small-text max"
          >メニュー編集の保護が一時解除されています。</span
        >
        <button
          type="button"
          class="border small"
          onclick={() => settingsState.lockMenuEditing()}
        >
          <i aria-hidden="true">lock</i>
          <span>再ロック</span>
        </button>
      </div>
    {/if}

    <ul class="list border no-margin">
      {#each sortedItems as item, idx (item.id)}
        <li class="menu-item-row">
          <div class="max menu-item-meta">
            <div class="row no-margin">
              <i class="small" aria-hidden="true">{item.icon}</i>
              <input
                type="text"
                class="menu-label-input"
                aria-label={`${item.id} の表示ラベル`}
                value={item.label}
                onchange={(e) =>
                  void settingsState.updateMenuItem(item.id, {
                    label: (e.currentTarget as HTMLInputElement).value,
                  })}
              />
            </div>
            <div class="row wrap no-margin menu-toggles">
              <label class="checkbox">
                <input
                  type="checkbox"
                  checked={item.showInAppBar}
                  onchange={(e) =>
                    void settingsState.updateMenuItem(item.id, {
                      showInAppBar: (e.currentTarget as HTMLInputElement)
                        .checked,
                    })}
                />
                <span>アプリバー</span>
              </label>
              <label class="checkbox">
                <input
                  type="checkbox"
                  checked={item.showInTabBar}
                  onchange={(e) =>
                    void settingsState.updateMenuItem(item.id, {
                      showInTabBar: (e.currentTarget as HTMLInputElement)
                        .checked,
                    })}
                />
                <span>タブバー</span>
              </label>
              <label class="checkbox">
                <input
                  type="checkbox"
                  checked={item.showInDrawer}
                  onchange={(e) =>
                    void settingsState.updateMenuItem(item.id, {
                      showInDrawer: (e.currentTarget as HTMLInputElement)
                        .checked,
                    })}
                />
                <span>ドロワー</span>
              </label>
            </div>
          </div>

          <button
            type="button"
            class="circle transparent small"
            aria-label="上へ移動"
            disabled={idx === 0}
            onclick={() => void settingsState.moveMenuItem(item.id, "up")}
          >
            <i aria-hidden="true">arrow_upward</i>
          </button>
          <button
            type="button"
            class="circle transparent small"
            aria-label="下へ移動"
            disabled={idx === sortedItems.length - 1}
            onclick={() => void settingsState.moveMenuItem(item.id, "down")}
          >
            <i aria-hidden="true">arrow_downward</i>
          </button>
        </li>
      {/each}
    </ul>

    <nav class="right-align no-margin">
      <button
        type="button"
        class="border small"
        onclick={() => void settingsState.resetMenuLayout()}
      >
        <i aria-hidden="true">restart_alt</i>
        <span>メニュー配置を初期値に戻す</span>
      </button>
    </nav>
  {/if}
</article>

<style lang="scss">
  .settings-section {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .unlock-form {
    gap: 0.75rem;
    margin-block-start: 0.75rem;
  }

  .menu-item-row {
    gap: 0.5rem;
    align-items: center;
  }

  .menu-item-meta {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    min-inline-size: 0;
  }

  .menu-label-input {
    border: 1px solid var(--outline-variant);
    border-radius: 0.45rem;
    padding: 0.25rem 0.5rem;
    background: var(--surface);
    color: var(--on-surface);
    inline-size: min(14rem, 100%);
  }

  .menu-toggles {
    gap: 0.85rem;
    font-size: 0.85rem;
  }
</style>
