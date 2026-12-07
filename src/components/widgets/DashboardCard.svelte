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

<article class="fill s12 m6 l3" data-card-id={id}>
  <h5>{title}</h5>
  <p>{content}</p>
</article>
