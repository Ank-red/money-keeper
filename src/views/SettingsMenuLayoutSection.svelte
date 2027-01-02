<script lang="ts">
  import { Icon } from "aquarim/svelte";
  import {
    countActiveSettingsPlacements,
    countEnabledMenuSystems,
  } from "../core/db.ts";
  import type { MenuLayoutItem } from "../core/types.ts";
  import { settingsState } from "../states/settingsState.svelte.ts";

  let unlockPin = $state("");
  let unlockError = $state<string | null>(null);
  let menuError = $state<string | null>(null);

  const sortedItems = $derived(
    [...settingsState.menuLayout.items].sort(
      (a, b) => a.sortOrder - b.sortOrder,
    ),
  );

  const enabledSystemCount = $derived(
    countEnabledMenuSystems(settingsState.menuLayout),
  );

  const activeSettingsCount = $derived(
    countActiveSettingsPlacements(settingsState.menuLayout),
  );

  const isLastEnabledSystem = (
    system: "tabBar" | "leftDrawer" | "rightDrawer",
  ): boolean => {
    if (enabledSystemCount > 1) {
      return false;
    }
    if (system === "tabBar") {
      return settingsState.menuLayout.enableTabBar;
    }
    if (system === "leftDrawer") {
      return settingsState.menuLayout.enableLeftDrawer;
    }
    return settingsState.menuLayout.enableRightDrawer;
  };

  const isLastSettingsPlacement = (
    item: MenuLayoutItem,
    system: "tabBar" | "leftDrawer" | "rightDrawer",
  ): boolean => {
    if (item.id !== "settings" || activeSettingsCount > 1) {
      return false;
    }
    if (system === "tabBar") {
      return settingsState.menuLayout.enableTabBar && item.showInTabBar;
    }
    if (system === "leftDrawer") {
      return settingsState.menuLayout.enableLeftDrawer && item.showInLeftDrawer;
    }
    return settingsState.menuLayout.enableRightDrawer && item.showInRightDrawer;
  };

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

  const getCurrentSystemEnabled = (
    system: "tabBar" | "leftDrawer" | "rightDrawer",
  ): boolean => {
    const map = {
      tabBar: settingsState.menuLayout.enableTabBar,
      leftDrawer: settingsState.menuLayout.enableLeftDrawer,
      rightDrawer: settingsState.menuLayout.enableRightDrawer,
    };
    return map[system];
  };

  const handleSystemToggle = async (
    system: "tabBar" | "leftDrawer" | "rightDrawer",
    event: Event,
  ) => {
    menuError = null;
    const target = event.currentTarget as HTMLInputElement;
    try {
      await settingsState.setMenuSystemEnabled(system, target.checked);
    } catch (err) {
      target.checked = getCurrentSystemEnabled(system);
      menuError =
        err instanceof Error
          ? err.message
          : "ナビゲーション系統の変更に失敗しました。";
    }
  };

  const handleItemSystemToggle = async (
    item: MenuLayoutItem,
    field: "showInTabBar" | "showInLeftDrawer" | "showInRightDrawer",
    event: Event,
  ) => {
    menuError = null;
    const target = event.currentTarget as HTMLInputElement;
    try {
      await settingsState.updateMenuItem(item.id, {
        [field]: target.checked,
      });
    } catch (err) {
      target.checked = item[field];
      menuError =
        err instanceof Error
          ? err.message
          : "メニュー項目の変更に失敗しました。";
    }
  };
</script>

<article class="no-margin settings-section">
  <div class="row wrap">
    <h5 class="max no-margin">メニューレイアウト（3系統）</h5>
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
      <p class="bold">
        メニューレイアウトの変更は暗証番号（PIN）でロックされています。
      </p>
      <form
        class="row wrap unlock-form"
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
          <Icon name="lock_open" />
          <span>編集を解除</span>
        </button>
      </form>
      {#if unlockError}
        <p class="error-text small-text">{unlockError}</p>
      {/if}
    </article>
  {:else}
    {#if settingsState.hasPinConfigured && settingsState.menuLayout.lockMenuEditingWithPin}
      <div class="row">
        <span class="small-text max">
          メニュー編集の保護が一時解除されています。
        </span>
        <button
          type="button"
          class="border small"
          onclick={() => settingsState.lockMenuEditing()}
        >
          <Icon name="lock" />
          <span>再ロック</span>
        </button>
      </div>
    {/if}

    <article class="fill no-margin system-panel">
      <div class="bold">有効にするナビゲーション系統</div>
      <div class="small-text">
        「ナビバー（PC左レール／モバイル下バー）」「左ドロワー」「右ドロワー」を自由に組み合わせられます（最低
        1
        系統は常に有効になり、狭幅で溢れた項目は優先度順に自動畳み込みされます）。
      </div>
      <div class="row wrap system-switches">
        <label class="switch">
          <input
            type="checkbox"
            checked={settingsState.menuLayout.enableTabBar}
            disabled={isLastEnabledSystem("tabBar")}
            onchange={(e) => void handleSystemToggle("tabBar", e)}
          />
          <span>ナビバー</span>
        </label>
        <label class="switch">
          <input
            type="checkbox"
            checked={settingsState.menuLayout.enableLeftDrawer}
            disabled={isLastEnabledSystem("leftDrawer")}
            onchange={(e) => void handleSystemToggle("leftDrawer", e)}
          />
          <span>左ドロワー</span>
        </label>
        <label class="switch">
          <input
            type="checkbox"
            checked={settingsState.menuLayout.enableRightDrawer}
            disabled={isLastEnabledSystem("rightDrawer")}
            onchange={(e) => void handleSystemToggle("rightDrawer", e)}
          />
          <span>右ドロワー</span>
        </label>
      </div>
      {#if enabledSystemCount <= 1}
        <div class="small-text primary-text">
          ※ ナビゲーション締め出し防止のため、最後の 1 系統はオフにできません。
        </div>
      {/if}
    </article>

    <div class="menu-item-list" role="list">
      {#each sortedItems as item, idx (item.id)}
        <div class="menu-item-row" role="listitem">
          <div class="menu-item-meta">
            <div class="row wrap no-margin menu-item-head">
              <Icon name={item.icon} size="1.1rem" />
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
              {#if item.id.startsWith("page:")}
                <span class="chip small no-margin">カスタムページ</span>
              {/if}
            </div>
            <div class="row wrap no-margin menu-toggles">
              <label class="checkbox">
                <input
                  type="checkbox"
                  checked={item.showInTabBar}
                  disabled={isLastSettingsPlacement(item, "tabBar")}
                  onchange={(e) =>
                    void handleItemSystemToggle(item, "showInTabBar", e)}
                />
                <span class:dimmed={!settingsState.menuLayout.enableTabBar}>
                  ナビバー
                </span>
              </label>
              <label class="checkbox">
                <input
                  type="checkbox"
                  checked={item.showInLeftDrawer}
                  disabled={isLastSettingsPlacement(item, "leftDrawer")}
                  onchange={(e) =>
                    void handleItemSystemToggle(item, "showInLeftDrawer", e)}
                />
                <span class:dimmed={!settingsState.menuLayout.enableLeftDrawer}>
                  左ドロワー
                </span>
              </label>
              <label class="checkbox">
                <input
                  type="checkbox"
                  checked={item.showInRightDrawer}
                  disabled={isLastSettingsPlacement(item, "rightDrawer")}
                  onchange={(e) =>
                    void handleItemSystemToggle(item, "showInRightDrawer", e)}
                />
                <span
                  class:dimmed={!settingsState.menuLayout.enableRightDrawer}
                >
                  右ドロワー
                </span>
              </label>
            </div>
            {#if item.id === "settings" && activeSettingsCount <= 1}
              <div class="small-text primary-text">
                ※ 設定画面への導線を 1
                箇所以上残すため、最後の有効チェックは解除できません。
              </div>
            {/if}
          </div>

          <div class="row no-margin menu-order-buttons">
            <button
              type="button"
              class="circle transparent small"
              aria-label="上へ移動"
              disabled={idx === 0}
              onclick={() => void settingsState.moveMenuItem(item.id, "up")}
            >
              <Icon name="arrow_upward" />
            </button>
            <button
              type="button"
              class="circle transparent small"
              aria-label="下へ移動"
              disabled={idx === sortedItems.length - 1}
              onclick={() => void settingsState.moveMenuItem(item.id, "down")}
            >
              <Icon name="arrow_downward" />
            </button>
          </div>
        </div>
      {/each}
    </div>

    <nav class="right-align">
      <button
        type="button"
        class="border small"
        onclick={() => void settingsState.resetMenuLayout()}
      >
        <Icon name="restart_alt" />
        <span>メニュー配置を初期値に戻す</span>
      </button>
    </nav>
  {/if}
</article>

<style>
  .settings-section {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .unlock-form {
    gap: 0.75rem;
    margin-block-start: 0.75rem;
  }

  .system-panel {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .system-switches {
    gap: 1rem;
  }

  .menu-item-list {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--outline-variant);
    border-radius: 0.75rem;
  }

  .menu-item-row {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.65rem;
    padding: 0.75rem 0.9rem;
    border-bottom: 1px solid var(--outline-variant);
  }

  .menu-item-row:last-child {
    border-bottom: none;
  }

  .menu-item-meta {
    display: flex;
    flex: 1 1 15rem;
    flex-direction: column;
    gap: 0.45rem;
    min-inline-size: 0;
  }

  .menu-item-head {
    align-items: center;
    gap: 0.5rem;
  }

  .menu-label-input {
    inline-size: min(14rem, 100%);
    padding: 0.25rem 0.5rem;
    color: var(--on-surface);
    background: var(--surface);
    border: 1px solid var(--outline-variant);
    border-radius: 0.45rem;
  }

  .menu-toggles {
    gap: 0.85rem;
    font-size: 0.85rem;
  }

  .menu-order-buttons {
    flex-shrink: 0;
    gap: 0.2rem;
  }

  .dimmed {
    opacity: 0.5;
  }
</style>
