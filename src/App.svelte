<script lang="ts">
  import { onMount } from "svelte";
  import BarHeader from "./components/BarHeader.svelte";
  import DialogPinLock from "./components/DialogPinLock.svelte";
  import DialogTransaction from "./components/DialogTransaction.svelte";
  import { DEFAULT_HOME_PAGE_SLUG } from "./core/types.ts";
  import { ledgerState } from "./states/ledgerState.svelte.ts";
  import { routerState } from "./states/routerState.svelte.ts";
  import { settingsState } from "./states/settingsState.svelte.ts";
  import About from "./views/About.svelte";
  import Accounts from "./views/Accounts.svelte";
  import CustomPage from "./views/CustomPage.svelte";
  import Import from "./views/Import.svelte";
  import Introduction from "./views/Introduction.svelte";
  import NotFound from "./views/NotFound.svelte";
  import Settings from "./views/Settings.svelte";
  import Timeline from "./views/Timeline.svelte";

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
  <DialogPinLock />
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
  <BarHeader />
  <main class="responsive">
    {#if routerState.currentPath === ""}
      <Introduction />
    {:else if routerState.currentPath === "timeline"}
      <Timeline />
    {:else if routerState.currentPath === "accounts"}
      <Accounts />
    {:else if routerState.currentPath === "import"}
      <Import />
    {:else if isCustomPageRoute || routerState.currentPath === "dashboard"}
      <CustomPage />
    {:else if routerState.currentPath === "settings"}
      <Settings />
    {:else if routerState.currentPath === "about"}
      <About />
    {:else}
      <NotFound />
    {/if}
    {#if settingsState.menuLayout.enableTabBar}
      <div class="app-bottom-spacer" aria-hidden="true"></div>
    {/if}
  </main>
  <DialogTransaction />
{/if}

<style>
  .app-boot-placeholder {
    position: fixed;
    inset: 0;
    display: flex;
    justify-content: center;
    align-items: center;
    background-color: var(--surface);
  }
</style>
