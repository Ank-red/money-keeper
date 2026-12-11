<script lang="ts">
  import { DEFAULT_HOME_PAGE_SLUG } from "../core/types";
  import { ledgerState } from "../states/ledgerState.svelte";
  import { routerState } from "../states/routerState.svelte";

  const goHome = () => {
    const targetPath = ledgerState.initialized
      ? ledgerState.getDefaultHomePagePath()
      : `pages/${DEFAULT_HOME_PAGE_SLUG}`;
    routerState.navigate(targetPath);
  };
</script>

<section id="page-not-found">
  <article class="center-align not-found-card">
    <h2 class="no-margin">🌸404 Not Found🌸</h2>
    <p class="no-margin">(´・ω・｀)内容が無いようだ</p>
    <nav class="center-align no-margin">
      <button type="button" class="ripple primary" onclick={goHome}>
        <i aria-hidden="true">home</i>
        <span>ホームへ戻る</span>
      </button>
    </nav>
  </article>
</section>

<style lang="scss">
  .not-found-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1rem;
    padding: 2.5rem 1.5rem;
  }
</style>
