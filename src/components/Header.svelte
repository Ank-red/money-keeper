<script lang="ts">
  import { routeLink, routerState } from "../states/routerState.svelte";
  import { settingsState } from "../states/settingsState.svelte";
  import { transactionModal } from "../states/transactionModal.svelte";
  import ThemeModeChange from "./ThemeModeChange.svelte";

  // ナビゲーションドロワーを開閉する
  const toggleNavDrawer = () => {
    ui("#nav-drawer");
  };

  // 全画面共通の取引追加ダイアログを開く
  const openTransactionDialog = () => {
    transactionModal.open("expense");
  };

  const lockWithDrawerClose = () => {
    toggleNavDrawer();
    settingsState.lockNow();
  };
</script>

<!-- アプリバー -->
<header class="fixed transparent app-header">
  <nav class="toolbar elevate primary app-toolbar">
    <button
      type="button"
      class="circle transparent"
      aria-label="メニューを開く"
      onclick={toggleNavDrawer}
    >
      <i aria-hidden="true">menu</i>
    </button>
    <div class="max"></div>
    <button
      type="button"
      class="ripple circle transparent l m"
      aria-label="取引を追加"
      onclick={openTransactionDialog}
    >
      <i aria-hidden="true">add</i>
    </button>
    {#each settingsState.appBarMenuItems as item (item.id)}
      <a
        href={routerState.resolveHref(item.path)}
        class="ripple l m"
        class:active={routerState.isActive(item.path)}
        use:routeLink={item.path}
      >
        <i aria-hidden="true">{item.icon}</i>
        <span>{item.label}</span>
      </a>
    {/each}
    {#if settingsState.hasPinConfigured}
      <button
        type="button"
        class="ripple circle transparent l m"
        aria-label="画面をロック"
        onclick={() => settingsState.lockNow()}
      >
        <i aria-hidden="true">lock</i>
      </button>
    {/if}
    <ThemeModeChange />
  </nav>
</header>

<!-- タブバー（スマホ） -->
<nav class="bottom s app-bottom-nav" aria-label="モバイルナビゲーション">
  {#each settingsState.tabBarMenuItems as item (item.id)}
    <a
      href={routerState.resolveHref(item.path)}
      class="app-bottom-link"
      class:active={routerState.isActive(item.path)}
      aria-label={item.label}
      use:routeLink={item.path}
    >
      <i aria-hidden="true">{item.icon}</i>
    </a>
  {/each}
  <button
    type="button"
    class="ripple square round s app-bottom-add-btn"
    aria-label="取引を追加"
    onclick={openTransactionDialog}
  >
    <i aria-hidden="true">add</i>
  </button>
</nav>

<!-- ナビゲーションドロワー -->
<dialog id="nav-drawer" class="left nav-drawer">
  <header class="row no-margin nav-drawer-header">
    <h5 class="max no-margin">{APP_TITLE}</h5>
    <button
      type="button"
      class="circle transparent"
      aria-label="メニューを閉じる"
      onclick={toggleNavDrawer}
    >
      <i aria-hidden="true">close</i>
    </button>
  </header>
  <ul class="list nav-drawer-list">
    {#each settingsState.drawerMenuItems as item (item.id)}
      <li class="nav-drawer-item">
        <a
          href={routerState.resolveHref(item.path)}
          class="wave nav-drawer-link"
          class:active={routerState.isActive(item.path)}
          onclick={toggleNavDrawer}
          use:routeLink={item.path}
        >
          <i aria-hidden="true">{item.icon}</i>
          <span>{item.label}</span>
        </a>
      </li>
    {/each}
    {#if settingsState.hasPinConfigured}
      <li class="nav-drawer-item">
        <button
          type="button"
          class="wave nav-drawer-link transparent max left-align"
          onclick={lockWithDrawerClose}
        >
          <i aria-hidden="true">lock</i>
          <span>画面をロック</span>
        </button>
      </li>
    {/if}
  </ul>
</dialog>

<style lang="scss">
  .app-header {
    justify-items: center;
    padding: calc(var(--top, 0px) + 0.75rem) 1rem 0.25rem;
    min-block-size: auto;
    background: transparent;
  }

  .app-toolbar {
    inline-size: min(100%, 73rem);
  }

  .app-bottom-nav {
    inline-size: 100%;
    max-inline-size: 100vw;
    box-sizing: border-box;
    gap: 0.25rem;
    padding-inline: 0.375rem;
    justify-content: space-around;
    overflow: hidden;
  }

  .app-bottom-link {
    flex: 1 1 0 !important;
    inline-size: auto !important;
    min-inline-size: 0 !important;
    max-inline-size: 4rem;
    align-items: center;
    justify-content: center;
    padding-inline: 0;
  }

  .app-bottom-link > i {
    padding: 0.25rem 0.375rem !important;
  }

  .app-bottom-add-btn {
    flex: 0 0 auto !important;
    inline-size: 2.75rem;
    block-size: 2.75rem;
    min-inline-size: 2.75rem;
    padding: 0;
  }

  .nav-drawer {
    inline-size: min(20rem, 85vw);
    min-inline-size: 0;
    padding-block-end: calc(1rem + var(--bottom, 0px));
  }

  .nav-drawer-header {
    min-block-size: 3.5rem;
    padding-inline: 0.5rem 0;
  }

  .nav-drawer-list {
    gap: 0.25rem;
    margin-block-start: 0.5rem;
  }

  .nav-drawer-item {
    border-radius: 1.75rem;
    overflow: hidden;
  }

  .nav-drawer-link {
    border-radius: 1.75rem;
  }

  .nav-drawer-link.active {
    background-color: var(--secondary-container);
    color: var(--on-secondary-container);
  }
</style>
