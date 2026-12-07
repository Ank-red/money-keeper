<script lang="ts">
  import { routeLink, routerState } from "../states/routerState.svelte";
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
      <i>menu</i>
    </button>
    <div class="max"></div>
    <button
      type="button"
      class="ripple circle transparent l m"
      aria-label="取引を追加"
      onclick={openTransactionDialog}
    >
      <i>add</i>
    </button>
    <a
      href="dashboard"
      class="ripple l m"
      class:active={routerState.isActive("dashboard")}
      use:routeLink
    >
      <i>dashboard</i>
      <span>ダッシュボード</span>
    </a>
    <ThemeModeChange />
  </nav>
</header>

<!-- タブバー（スマホ） -->
<nav class="bottom s">
  <a
    href="dashboard"
    class:active={routerState.isActive("dashboard")}
    aria-label="ダッシュボード"
    use:routeLink
  >
    <i>dashboard</i>
  </a>
  <button
    type="button"
    class="ripple square round extra s"
    aria-label="取引を追加"
    onclick={openTransactionDialog}
  >
    <i>add</i>
  </button>
  <a
    href="settings"
    class:active={routerState.isActive("settings")}
    aria-label="設定"
    use:routeLink
  >
    <i>settings</i>
  </a>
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
      <i>close</i>
    </button>
  </header>
  <ul class="list nav-drawer-list">
    <li class="nav-drawer-item">
      <a
        href="dashboard"
        class="wave nav-drawer-link"
        class:active={routerState.isActive("dashboard")}
        onclick={toggleNavDrawer}
        use:routeLink
      >
        <i>dashboard</i>
        <span>ダッシュボード</span>
      </a>
    </li>
    <li class="nav-drawer-item">
      <a
        href="settings"
        class="wave nav-drawer-link"
        class:active={routerState.isActive("settings")}
        onclick={toggleNavDrawer}
        use:routeLink
      >
        <i>settings</i>
        <span>設定</span>
      </a>
    </li>
    <li class="nav-drawer-item">
      <a
        href="about"
        class="wave nav-drawer-link"
        class:active={routerState.isActive("about")}
        onclick={toggleNavDrawer}
        use:routeLink
      >
        <i>info</i>
        <span>{APP_TITLE}について</span>
      </a>
    </li>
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
