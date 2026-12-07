<script lang="ts">
  import { link } from "svelte-routing";
  import { routerState } from "../states/routerState.svelte";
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
<header class="fixed transparent center-align margin">
  <nav class="toolbar elevate primary">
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
      class="ripple transparent l m"
      aria-label="取引を追加"
      onclick={openTransactionDialog}
    >
      <i>add</i>
    </button>
    <a
      href="dashboard"
      class="button ripple transparent l m"
      class:active={routerState.isActive("dashboard")}
      use:link
    >
      <i>dashboard</i>
      <span>ダッシュボード</span>
    </a>
    <ThemeModeChange />
  </nav>
</header>

<!-- タブバー（スマホ） -->
<nav class="bottom max s">
  <a
    href="dashboard"
    class:active={routerState.isActive("dashboard")}
    aria-label="ダッシュボード"
    use:link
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
    use:link
  >
    <i>settings</i>
  </a>
</nav>

<!-- ナビゲーションドロワー -->
<dialog id="nav-drawer" class="left">
  <div class="large-space"></div>
  <header>
    <h5 class="max">{APP_TITLE}</h5>
    <button
      type="button"
      class="circle transparent"
      aria-label="メニューを閉じる"
      onclick={toggleNavDrawer}
    >
      <i>close</i>
    </button>
  </header>
  <ul class="list">
    <li class="wave round">
      <a
        href="dashboard"
        class:active={routerState.isActive("dashboard")}
        onclick={toggleNavDrawer}
        use:link
      >
        <i>dashboard</i>
        <span>ダッシュボード</span>
      </a>
    </li>
    <li class="wave round">
      <a
        href="settings"
        class:active={routerState.isActive("settings")}
        onclick={toggleNavDrawer}
        use:link
      >
        <i>settings</i>
        <span>設定</span>
      </a>
    </li>
    <li class="wave round">
      <a
        href="about"
        class:active={routerState.isActive("about")}
        onclick={toggleNavDrawer}
        use:link
      >
        <i>info</i>
        <span>{APP_TITLE}について</span>
      </a>
    </li>
  </ul>
</dialog>
