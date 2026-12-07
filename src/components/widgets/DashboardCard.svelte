<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    /** カードを識別するための固定 ID */
    id: string;
    /** カードの見出し */
    title: string;
    /** 補助説明（任意） */
    subtitle?: string;
    /** グリッド幅クラス（例: `"s12 m6 l3"` / `"s12 m6 l6"`） */
    spanClass?: string;
    /** カード本体コンテンツ */
    children?: Snippet;
  }

  let {
    id,
    title,
    subtitle,
    spanClass = "s12 m6 l3",
    children,
  }: Props = $props();
</script>

<article class={`fill dashboard-card ${spanClass}`} data-card-id={id}>
  <header class="row no-margin card-header">
    <div class="max card-title-wrap">
      <h6 class="bold no-margin">{title}</h6>
      {#if subtitle}
        <div class="small-text card-subtitle">{subtitle}</div>
      {/if}
    </div>
    <i class="small drag-handle" aria-hidden="true">drag_indicator</i>
  </header>
  <div class="card-body">
    {@render children?.()}
  </div>
</article>

<style lang="scss">
  .dashboard-card {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .card-header {
    padding: 0;
    min-block-size: auto;
    gap: 0.5rem;
  }

  .card-title-wrap {
    min-inline-size: 0;
  }

  .card-subtitle {
    opacity: 0.78;
  }

  .drag-handle {
    opacity: 0.45;
    cursor: grab;
  }

  .card-body {
    min-inline-size: 0;
  }
</style>
