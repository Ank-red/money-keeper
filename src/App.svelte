<script lang="ts">
  import { onMount } from "svelte";
  import { Route, Router } from "svelte-routing";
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

  const basepath = import.meta.env.BASE_URL;

  onMount(() => {
    const cleanupRouter = routerState.init();
    void settingsState.init();
    void ledgerState.init();
    return cleanupRouter;
  });
</script>

<div>
  <Router {basepath}>
    <Header />
    <main class="responsive">
      <div class="large-space"></div>
      <Route path="/">
        <Introduction />
      </Route>
      <Route path="dashboard">
        <DashBoard />
      </Route>
      <Route path="settings">
        <Settings />
      </Route>
      <Route path="about">
        <About />
      </Route>
      <Route path="/*" component={NotFound} />
      <div class="large-space s"></div>
      <div class="large-space s"></div>
    </main>
    <DialogTransaction />
  </Router>
</div>
