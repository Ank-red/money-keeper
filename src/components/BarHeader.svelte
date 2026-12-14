<script lang="ts">
  import { routeLink, routerState } from "../states/routerState.svelte";
  import { settingsState } from "../states/settingsState.svelte";
  import { transactionModal } from "../states/transactionDialogState.svelte";
  import FieldThemeToggle from "./FieldThemeToggle.svelte";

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

  const lockWithDrawerClose = (side: "left" | "right") => {
    if (side === "left") {
      toggleLeftDrawer();
    } else {
      toggleRightDrawer();
    }
    settingsState.lockNow();
  };
</script>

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

<!-- スリム上部ヘッダー（Window Controls Overlay ドラッグ領域・左右ドロワー開閉・ロック・テーマ切替） -->
<header class="app-header">
  <nav>
    {#if settingsState.menuLayout.enableLeftDrawer}
      <button
        type="button"
        class="circle transparent"
        aria-label="左メニューを開く"
        title="左メニューを開く"
        onclick={toggleLeftDrawer}
      >
        <i aria-hidden="true">menu</i>
      </button>
    {/if}
    <div class="max">
      <h6 class="small no-margin">{APP_TITLE}</h6>
    </div>
    {#if !settingsState.menuLayout.enableTabBar}
      <button
        type="button"
        class="circle primary"
        aria-label="取引を追加"
        title="取引を追加"
        onclick={openTransactionDialog}
      >
        <i aria-hidden="true">add</i>
      </button>
    {/if}
    {#if settingsState.hasPinConfigured}
      <button
        type="button"
        class="circle transparent"
        aria-label="画面をロック"
        title="画面をロック"
        onclick={() => settingsState.lockNow()}
      >
        <i aria-hidden="true">lock</i>
      </button>
    {/if}
    <FieldThemeToggle />
    {#if settingsState.menuLayout.enableRightDrawer}
      <button
        type="button"
        class="circle transparent"
        aria-label="右メニューを開く"
        title="右メニューを開く"
        onclick={toggleRightDrawer}
      >
        <i aria-hidden="true">menu_open</i>
      </button>
    {/if}
  </nav>
</header>

<!-- 左ナビゲーションドロワー -->
{#if settingsState.menuLayout.enableLeftDrawer}
  <dialog id="nav-drawer-left" class="left app-nav-drawer">
    <nav>
      <h5 class="max no-margin">{APP_TITLE}</h5>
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
      {#if settingsState.hasPinConfigured}
        <li>
          <button
            type="button"
            class="wave transparent max left-align"
            onclick={() => lockWithDrawerClose("left")}
          >
            <i aria-hidden="true">lock</i>
            <span>画面をロック</span>
          </button>
        </li>
      {/if}
    </ul>
  </dialog>
{/if}

<!-- 右ナビゲーションドロワー -->
{#if settingsState.menuLayout.enableRightDrawer}
  <dialog id="nav-drawer-right" class="right app-nav-drawer">
    <nav>
      <h5 class="max no-margin">{APP_TITLE}</h5>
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
      {#if settingsState.hasPinConfigured}
        <li>
          <button
            type="button"
            class="wave transparent max left-align"
            onclick={() => lockWithDrawerClose("right")}
          >
            <i aria-hidden="true">lock</i>
            <span>画面をロック</span>
          </button>
        </li>
      {/if}
    </ul>
  </dialog>
{/if}
