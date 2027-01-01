<script lang="ts">
  import { BarTitle } from "@ankred/toolkit-ui/svelte";
  import type { TitlebarAction } from "@ankred/toolkit-ui/types";
  import { routeLink, routerState } from "../states/routerState.svelte.ts";
  import { settingsState } from "../states/settingsState.svelte.ts";
  import { transactionModal } from "../states/transactionDialogState.svelte.ts";

  // 左ナビゲーションドロワーを開閉する
  const toggleLeftDrawer = () => {
    ui("#nav-drawer-left");
  };

  // 右ナビゲーションドロワーを開閉する
  const toggleRightDrawer = () => {
    ui("#nav-drawer-right");
  };

  // 全画面共通の取引追加ダイアログを開く
  const openTransactionDialog = () => {
    transactionModal.open("expense");
  };

  const titlebarActions = $derived.by<readonly TitlebarAction[]>(() => {
    const actions: TitlebarAction[] = [];
    if (settingsState.menuLayout.enableLeftDrawer) {
      actions.push({
        id: "left-drawer",
        icon: "menu",
        title: "左メニューを開く",
        ariaLabel: "左メニューを開く",
        onClick: toggleLeftDrawer,
      });
    }
    if (!settingsState.menuLayout.enableTabBar) {
      actions.push({
        id: "add-transaction",
        icon: "add",
        label: "取引を追加",
        variant: "chip",
        tone: "primary",
        title: "取引を追加",
        ariaLabel: "取引を追加",
        onClick: openTransactionDialog,
      });
    }
    if (settingsState.hasPinConfigured) {
      actions.push({
        id: "lock-screen",
        icon: "lock",
        title: "画面をロック",
        ariaLabel: "画面をロック",
        onClick: () => settingsState.lockNow(),
      });
    }
    if (settingsState.menuLayout.enableRightDrawer) {
      actions.push({
        id: "right-drawer",
        icon: "menu_open",
        title: "右メニューを開く",
        ariaLabel: "右メニューを開く",
        onClick: toggleRightDrawer,
      });
    }
    return actions;
  });
</script>

<!-- 共通アプリタイトルバー（Window Controls Overlay 対応・ドロワー開閉・ロック・テーマ切替を集約） -->
<BarTitle
  title={APP_TITLE}
  version={APP_VERSION}
  icon="account_balance_wallet"
  titleAlign="left"
  visibility="always"
  position="sticky"
  actions={titlebarActions}
  showThemeToggle={true}
  themeMode={settingsState.resolvedThemeMode}
  onToggleTheme={() => void settingsState.toggleLightDark()}
  syncBeerCssTop={true}
/>

<!-- 全画面共通の下タブバー -->
{#if settingsState.menuLayout.enableTabBar}
  <nav class="bottom app-bottom-nav" aria-label="メインナビゲーション">
    {#each settingsState.tabBarMenuItems as item (item.id)}
      <a
        href={routerState.resolveHref(item.path)}
        class:active={routerState.isActive(item.path)}
        aria-label={item.label}
        aria-current={routerState.isActive(item.path) ? "page" : undefined}
        use:routeLink={item.path}
      >
        <i aria-hidden="true">{item.icon}</i>
        <span>{item.label}</span>
      </a>
    {/each}
    <button
      type="button"
      class="circle primary"
      aria-label="取引を追加"
      title="取引を追加"
      onclick={openTransactionDialog}
    >
      <i aria-hidden="true">add</i>
    </button>
  </nav>
{/if}

<!-- 左ナビゲーションドロワー -->
{#if settingsState.menuLayout.enableLeftDrawer}
  <dialog id="nav-drawer-left" class="left app-nav-drawer">
    <nav>
      <h5 class="max no-margin">メニュー</h5>
      <button
        type="button"
        class="circle transparent"
        aria-label="左メニューを閉じる"
        onclick={toggleLeftDrawer}
      >
        <i aria-hidden="true">close</i>
      </button>
    </nav>
    <ul class="list">
      {#each settingsState.leftDrawerMenuItems as item (item.id)}
        <li>
          <a
            href={routerState.resolveHref(item.path)}
            class="wave"
            class:active={routerState.isActive(item.path)}
            aria-current={routerState.isActive(item.path) ? "page" : undefined}
            onclick={toggleLeftDrawer}
            use:routeLink={item.path}
          >
            <i aria-hidden="true">{item.icon}</i>
            <span>{item.label}</span>
          </a>
        </li>
      {/each}
    </ul>
  </dialog>
{/if}

<!-- 右ナビゲーションドロワー -->
{#if settingsState.menuLayout.enableRightDrawer}
  <dialog id="nav-drawer-right" class="right app-nav-drawer">
    <nav>
      <h5 class="max no-margin">サブメニュー</h5>
      <button
        type="button"
        class="circle transparent"
        aria-label="右メニューを閉じる"
        onclick={toggleRightDrawer}
      >
        <i aria-hidden="true">close</i>
      </button>
    </nav>
    <ul class="list">
      {#each settingsState.rightDrawerMenuItems as item (item.id)}
        <li>
          <a
            href={routerState.resolveHref(item.path)}
            class="wave"
            class:active={routerState.isActive(item.path)}
            aria-current={routerState.isActive(item.path) ? "page" : undefined}
            onclick={toggleRightDrawer}
            use:routeLink={item.path}
          >
            <i aria-hidden="true">{item.icon}</i>
            <span>{item.label}</span>
          </a>
        </li>
      {/each}
    </ul>
  </dialog>
{/if}
