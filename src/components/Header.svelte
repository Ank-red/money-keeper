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

<!-- タブバー（スマホ） -->
<nav class="bottom s app-bottom-nav" aria-label="モバイルナビゲーション">
  {#each settingsState.tabBarMenuItems as item (item.id)}
    <a
      href={routerState.resolveHref(item.path)}
      class:active={routerState.isActive(item.path)}
      aria-label={item.label}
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
    onclick={openTransactionDialog}
  >
    <i aria-hidden="true">add</i>
  </button>
</nav>

<!-- アプリバー -->
<header class="app-header">
  <nav>
    <button
      type="button"
      class="circle transparent"
      aria-label="メニューを開く"
      onclick={toggleNavDrawer}
    >
      <i aria-hidden="true">menu</i>
    </button>
    <div class="max">
      <h6 class="small">{APP_TITLE}</h6>
    </div>
    {#each settingsState.appBarMenuItems as item (item.id)}
      <a
        href={routerState.resolveHref(item.path)}
        class="button m l"
        class:border={!routerState.isActive(item.path)}
        aria-current={routerState.isActive(item.path) ? "page" : undefined}
        use:routeLink={item.path}
      >
        <i aria-hidden="true">{item.icon}</i>
        <span>{item.label}</span>
      </a>
    {/each}
    <button
      type="button"
      class="circle primary l m"
      aria-label="取引を追加"
      title="取引を追加"
      onclick={openTransactionDialog}
    >
      <i aria-hidden="true">add</i>
    </button>
    {#if settingsState.hasPinConfigured}
      <button
        type="button"
        class="circle transparent l m"
        aria-label="画面をロック"
        title="画面をロック"
        onclick={() => settingsState.lockNow()}
      >
        <i aria-hidden="true">lock</i>
      </button>
    {/if}
    <ThemeModeChange />
  </nav>
</header>

<!-- ナビゲーションドロワー -->
<dialog id="nav-drawer" class="left">
  <nav>
    <h5 class="max">{APP_TITLE}</h5>
    <button
      type="button"
      class="circle transparent"
      aria-label="メニューを閉じる"
      onclick={toggleNavDrawer}
    >
      <i aria-hidden="true">close</i>
    </button>
  </nav>
  <ul class="list">
    {#each settingsState.drawerMenuItems as item (item.id)}
      <li>
        <a
          href={routerState.resolveHref(item.path)}
          class="wave"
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
      <li>
        <button
          type="button"
          class="wave transparent max left-align"
          onclick={lockWithDrawerClose}
        >
          <i aria-hidden="true">lock</i>
          <span>画面をロック</span>
        </button>
      </li>
    {/if}
  </ul>
</dialog>
