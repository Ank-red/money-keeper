<script lang="ts">
  /** タイムライン各取引の統合元生ログ（RawEvent）展開ドロワー */
  import type { RawEvent } from "../core/types.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";

  interface Props {
    rawEventIds: readonly string[];
    rawEvents: readonly RawEvent[];
  }

  let { rawEventIds, rawEvents }: Props = $props();
</script>

<div class="raw-events-drawer">
  <div class="small-text bold">統合元の生ログ（RawEvent）</div>
  {#if rawEvents.length === 0}
    <div class="small-text">
      参照元の生ログが見つかりません（ID: {rawEventIds.join(", ") || "なし"}）。
    </div>
  {:else}
    <div class="border raw-events-list" role="list">
      {#each rawEvents as ev (ev.id)}
        <div class="raw-event-row" role="listitem">
          <div class="raw-event-meta">
            <div class="bold small-text">
              [{ev.source}] {ev.occurredDate}
              {#if ev.accountId !== undefined}
                ・{ledgerState.getAccountName(ev.accountId)}
              {/if}
              {#if typeof ev.payload.accountNameHint === "string" && ev.payload.accountNameHint}
                （元口座: {ev.payload.accountNameHint}）
              {/if}
              {#if ev.payload.isTransfer === true || ev.payload.isTransferHint === true}
                <span class="chip tiny">振替=1</span>
              {/if}
              {#if ev.payload.isCalculationTarget === false}
                <span class="chip tiny">計算対象=0</span>
              {/if}
            </div>
            <div class="small-text">
              {ev.payee || "(相手先なし)"}
              {#if ev.description && ev.description !== ev.payee}
                — {ev.description}
              {/if}
              {#if ev.externalId}
                <span class="ext-id">[外部ID: {ev.externalId}]</span>
              {/if}
            </div>
          </div>
          <span class="bold small-text raw-event-amount">
            {ev.amount >= 0 ? "+" : "-"}¥{Math.abs(ev.amount).toLocaleString()}
          </span>
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .raw-events-drawer {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    padding-top: 0.5rem;
    border-top: 1px dashed var(--outline-variant);
  }

  .raw-events-list {
    border-radius: 0.65rem;
    overflow: hidden;
  }

  .raw-event-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.55rem 0.75rem;
    border-bottom: 1px solid var(--outline-variant);
  }

  .raw-event-row:last-child {
    border-bottom: none;
  }

  .raw-event-meta {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .raw-event-amount {
    white-space: nowrap;
    flex-shrink: 0;
  }

  .ext-id {
    opacity: 0.65;
    font-family: monospace;
  }

  .chip.tiny {
    block-size: 1.25rem;
    padding: 0 0.45rem;
    font-size: 0.72rem;
  }
</style>
