<script lang="ts">
  import type { AppNavItem } from "aquarim";
  import { AppNav, Progress, TectPane, TectShell } from "aquarim/svelte";
  import { onMount } from "svelte";
  import BarHeader from "./components/BarHeader.svelte";
  import DialogPinLock from "./components/DialogPinLock.svelte";
  import DialogTransaction from "./components/DialogTransaction.svelte";
  import { DEFAULT_HOME_PAGE_SLUG } from "./core/types.ts";
  import { ledgerState } from "./states/ledgerState.svelte.ts";
  import { routerState } from "./states/routerState.svelte.ts";
  import { settingsState } from "./states/settingsState.svelte.ts";
  import { transactionModal } from "./states/transactionDialogState.svelte.ts";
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

  /** 現在パスに対応する AppNav 上のアクティブ項目 ID */
  const activeNavId = $derived(
    settingsState.tabBarMenuItems.find((item) =>
      routerState.isActive(item.path),
    )?.id,
  );

  /** AppNav 主項目（「設定」以外の有効タブバー項目） */
  const primaryNavItems = $derived<readonly AppNavItem[]>(
    settingsState.tabBarMenuItems
      .filter((item) => item.id !== "settings")
      .map((item, idx) => ({
        id: item.id,
        label: item.label,
        icon: item.icon,
        priority: Math.max(0, 5 - idx),
        onSelect: () => routerState.navigate(item.path),
      })),
  );

  /** AppNav ユーティリティ項目（取引追加アクション＋設定画面導線、モバイル畳み込み時も優先維持） */
  const utilityNavItems = $derived.by<readonly AppNavItem[]>(() => {
    const list: AppNavItem[] = [
      {
        id: "action:add-transaction",
        label: "取引追加",
        icon: "add_circle",
        kind: "action",
        pinned: true,
        active: transactionModal.isOpen,
        onSelect: () => transactionModal.open("expense"),
      },
    ];
    const settingsItem = settingsState.tabBarMenuItems.find(
      (item) => item.id === "settings",
    );
    if (settingsItem) {
      list.push({
        id: settingsItem.id,
        label: settingsItem.label,
        icon: settingsItem.icon,
        priority: 10,
        onSelect: () => routerState.navigate(settingsItem.path),
      });
    }
    return list;
  });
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
    <Progress variant="ring" ariaLabel="読み込み中" />
  </div>
{:else}
  <TectShell
    navMode={settingsState.menuLayout.enableTabBar ? "rail" : "none"}
    skipToId="mk-main-workspace"
  >
    {#snippet titlebar()}
      <BarHeader />
    {/snippet}

    {#snippet nav()}
      <AppNav
        bind:activeId={() => activeNavId, () => {}}
        items={primaryNavItems}
        utilityItems={utilityNavItems}
      />
    {/snippet}

    <TectPane id="mk-main-workspace" as="main" maxWidth="standard">
      <div class="mk-scope">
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
      </div>
    </TectPane>
  </TectShell>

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
