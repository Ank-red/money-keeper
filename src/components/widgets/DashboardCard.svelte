<script lang="ts">
  interface Props {
    /** カードを識別するための固定 ID */
    id: string;
    /** カードの見出し */
    title: string;
    /** カード本文 */
    content: string;
  }

  let { id, title, content }: Props = $props();
</script>

<article class="fill s12 m6 l3 dashboard-card" data-card-id={id}>
  <h6 class="bold no-margin">{title}</h6>
  <p class="card-content">{content}</p>
</article>

<style lang="scss">
  .dashboard-card {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .card-content {
    margin-block-start: 0.5rem;
  }
</style>
