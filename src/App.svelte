<script lang="ts">
  import { onMount } from "svelte";
  import DialogTransaction from "./components/DialogTransaction.svelte";
  import Header from "./components/Header.svelte";
  import AboutView from "./views/AboutView.svelte";
  import DashboardView from "./views/DashboardView.svelte";
  import IntroductionView from "./views/IntroductionView.svelte";
  import NotFoundView from "./views/NotFoundView.svelte";
  import SettingsView from "./views/SettingsView.svelte";
  import { ledgerState } from "./states/ledgerState.svelte";
  import { routerState } from "./states/routerState.svelte";
  import { settingsState } from "./states/settingsState.svelte";

  onMount(() => {
    const cleanupRouter = routerState.init();
    void settingsState.init();
    void ledgerState.init();
    return cleanupRouter;
  });
</script>

<div class="app-shell">
  <Header />
  <main class="responsive">
    {#if routerState.currentPath === ""}
      <IntroductionView />
    {:else if routerState.currentPath === "dashboard"}
      <DashboardView />
    {:else if routerState.currentPath === "settings"}
      <SettingsView />
    {:else if routerState.currentPath === "about"}
      <AboutView />
    {:else}
      <NotFoundView />
    {/if}
  </main>
  <DialogTransaction />
</div>
