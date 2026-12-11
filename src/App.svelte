<script lang="ts">
  import { onMount } from "svelte";
  import DialogTransaction from "./components/DialogTransaction.svelte";
  import Header from "./components/Header.svelte";
  import PinLockOverlay from "./components/PinLockOverlay.svelte";
  import { DEFAULT_HOME_PAGE_SLUG } from "./core/types";
  import { ledgerState } from "./states/ledgerState.svelte";
  import { routerState } from "./states/routerState.svelte";
  import { settingsState } from "./states/settingsState.svelte";
  import AboutView from "./views/AboutView.svelte";
  import AccountsView from "./views/AccountsView.svelte";
  import CustomPageView from "./views/CustomPageView.svelte";
  import ImportView from "./views/ImportView.svelte";
  import IntroductionView from "./views/IntroductionView.svelte";
  import NotFoundView from "./views/NotFoundView.svelte";
  import SettingsView from "./views/SettingsView.svelte";
  import TimelineView from "./views/TimelineView.svelte";

  onMount(() => {
    const cleanupRouter = routerState.init();
    void settingsState.load();
    return cleanupRouter;
  });

  // PIN ロック中は財務データを先読みせず、未ロックまたはアンロック完了後に初めてロードする
  $effect(() => {
    if (
      settingsState.initialized &&
      !settingsState.isLocked &&
      !ledgerState.initialized &&
      !ledgerState.isLoading
    ) {
      void ledgerState.loadAll();
    }
  });

  // 旧 `/dashboard` URL へのアクセスは既定のホームカスタムページへリダイレクトする
  $effect(() => {
    if (routerState.currentPath === "dashboard") {
      const targetPath = ledgerState.initialized
        ? ledgerState.getDefaultHomePagePath()
        : `pages/${DEFAULT_HOME_PAGE_SLUG}`;
      routerState.navigate(targetPath, { replace: true });
    }
  });

  const isCustomPageRoute = $derived(
    routerState.currentPath === "pages" ||
      routerState.currentPath.startsWith("pages/"),
  );
</script>

{#if settingsState.isLocked}
  <PinLockOverlay />
{:else if !settingsState.initialized}
  <div
    class="app-boot-placeholder"
    role="status"
    aria-busy="true"
    aria-label="読み込み中"
  >
    <progress class="circle"></progress>
  </div>
{:else}
  <Header />
  <main class="responsive">
    {#if routerState.currentPath === ""}
      <IntroductionView />
    {:else if routerState.currentPath === "timeline"}
      <TimelineView />
    {:else if routerState.currentPath === "accounts"}
      <AccountsView />
    {:else if routerState.currentPath === "import"}
      <ImportView />
    {:else if isCustomPageRoute || routerState.currentPath === "dashboard"}
      <CustomPageView />
    {:else if routerState.currentPath === "settings"}
      <SettingsView />
    {:else if routerState.currentPath === "about"}
      <AboutView />
    {:else}
      <NotFoundView />
    {/if}
    {#if settingsState.menuLayout.enableTabBar}
      <div class="app-bottom-spacer" aria-hidden="true"></div>
    {/if}
  </main>
  <DialogTransaction />
{/if}

<style lang="scss">
  .app-boot-placeholder {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background-color: var(--surface);
  }
</style>
