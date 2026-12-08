<script lang="ts">
  import { routerState } from "../states/routerState.svelte";
</script>

<section id="page-not-found">
  <article class="center-align not-found-card">
    <h2 class="no-margin">🌸404 Not Found🌸</h2>
    <p class="no-margin">(´・ω・｀)内容が無いようだ</p>
    <nav class="center-align no-margin">
      <button
        type="button"
        class="ripple primary"
        onclick={() => routerState.navigate("dashboard")}
      >
        <i aria-hidden="true">dashboard</i>
        <span>ダッシュボードへ戻る</span>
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
