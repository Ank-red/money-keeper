<script lang="ts">
  import type { ThemeMode, TitlebarAction } from "aquarim";
  import { BarTitle, Drawer, Icon } from "aquarim/svelte";
  import { routeLink, routerState } from "../states/routerState.svelte.ts";
  import { settingsState } from "../states/settingsState.svelte.ts";
  import { transactionModal } from "../states/transactionDialogState.svelte.ts";

  let leftDrawerOpen = $state(false);
  let rightDrawerOpen = $state(false);

  const aquarimThemeMode = $derived<ThemeMode>(
    settingsState.themeMode === "auto" ? "system" : settingsState.themeMode,
  );

  const titlebarActions = $derived.by<readonly TitlebarAction[]>(() => {
    const actions: TitlebarAction[] = [];
    if (settingsState.menuLayout.enableLeftDrawer) {
      actions.push({
        id: "left-drawer",
        icon: "menu",
        title: "左メニューを開く",
        ariaLabel: "左メニューを開く",
        active: leftDrawerOpen,
        onClick: () => {
          leftDrawerOpen = !leftDrawerOpen;
        },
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
        onClick: () => transactionModal.open("expense"),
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
        active: rightDrawerOpen,
        onClick: () => {
          rightDrawerOpen = !rightDrawerOpen;
        },
      });
    }
    return actions;
  });
</script>

<BarTitle
  title={APP_TITLE}
  version={APP_VERSION}
  icon="account_balance_wallet"
  titleAlign="left"
  visibility="always"
  position="flow"
  actions={titlebarActions}
  showThemeToggle={true}
  themeMode={aquarimThemeMode}
  onToggleTheme={() => void settingsState.toggleLightDark()}
/>

{#if settingsState.menuLayout.enableLeftDrawer}
  <Drawer
    bind:open={leftDrawerOpen}
    side="start"
    title="メニュー"
    icon="menu"
    width="18rem"
  >
    <nav class="drawer-nav" aria-label="左ドロワーナビゲーション">
      {#each settingsState.leftDrawerMenuItems as item (item.id)}
        <a
          href={routerState.resolveHref(item.path)}
          class="drawer-nav-link"
          class:is-active={routerState.isActive(item.path)}
          aria-current={routerState.isActive(item.path) ? "page" : undefined}
          onclick={() => {
            leftDrawerOpen = false;
          }}
          use:routeLink={item.path}
        >
          <Icon name={item.icon} size="1.2rem" />
          <span class="aq-truncate">{item.label}</span>
        </a>
      {/each}
    </nav>
  </Drawer>
{/if}

{#if settingsState.menuLayout.enableRightDrawer}
  <Drawer
    bind:open={rightDrawerOpen}
    side="end"
    title="サブメニュー"
    icon="menu_open"
    width="18rem"
  >
    <nav class="drawer-nav" aria-label="右ドロワーナビゲーション">
      {#each settingsState.rightDrawerMenuItems as item (item.id)}
        <a
          href={routerState.resolveHref(item.path)}
          class="drawer-nav-link"
          class:is-active={routerState.isActive(item.path)}
          aria-current={routerState.isActive(item.path) ? "page" : undefined}
          onclick={() => {
            rightDrawerOpen = false;
          }}
          use:routeLink={item.path}
        >
          <Icon name={item.icon} size="1.2rem" />
          <span class="aq-truncate">{item.label}</span>
        </a>
      {/each}
    </nav>
  </Drawer>
{/if}

<style>
  .drawer-nav {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .drawer-nav-link {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    min-block-size: 2.75rem;
    padding: 0.5rem 0.85rem;
    font-size: 0.9rem;
    font-weight: 600;
    text-decoration: none;
    color: var(--on-surface);
    border-radius: var(--aq-radius-full);
  }

  .drawer-nav-link.is-active {
    color: var(--on-secondary-container);
    background-color: var(--secondary-container);
  }

  @media (hover: hover) {
    .drawer-nav-link:not(.is-active):hover {
      background-color: var(--aq-hover-overlay);
    }
  }
</style>
