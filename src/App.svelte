<script lang="ts">
  import { onMount } from "svelte";
  import DialogTransaction from "./components/DialogTransaction.svelte";
  import Header from "./components/Header.svelte";
  import About from "./pages/About.svelte";
  import DashBoard from "./pages/Dashboard.svelte";
  import Introduction from "./pages/Introduction.svelte";
  import NotFound from "./pages/NotFound.svelte";
  import Settings from "./pages/Settings.svelte";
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
      <Introduction />
    {:else if routerState.currentPath === "dashboard"}
      <DashBoard />
    {:else if routerState.currentPath === "settings"}
      <Settings />
    {:else if routerState.currentPath === "about"}
      <About />
    {:else}
      <NotFound />
    {/if}
  </main>
  <DialogTransaction />
</div>
