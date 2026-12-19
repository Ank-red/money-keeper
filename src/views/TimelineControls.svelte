<script lang="ts">
  /** タイムライン画面の月切替バー・絞り込みカード・選択統合バー */
  import type { MonthlySummary, TransactionType } from "../core/types.ts";
  import { UNLINKED_ACCOUNT_FILTER_VALUE } from "../core/types.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";

  interface Props {
    showAllMonths: boolean;
    hideTransfers: boolean;
    searchQuery: string;
    filterType: "all" | TransactionType;
    filterAccountId: string;
    filterCategoryId: string;
    monthSummary: MonthlySummary;
    visibleCount: number;
    filteredCount: number;
    hasActiveFilters: boolean;
    selectionMode: boolean;
    selectedCount: number;
    isProcessing: boolean;
    onResetFilters: () => void;
    onMergeSelected: (asTransfer: boolean) => void;
  }

  let {
    showAllMonths = $bindable(),
    hideTransfers = $bindable(),
    searchQuery = $bindable(),
    filterType = $bindable(),
    filterAccountId = $bindable(),
    filterCategoryId = $bindable(),
    monthSummary,
    visibleCount,
    filteredCount,
    hasActiveFilters,
    selectionMode,
    selectedCount,
    isProcessing,
    onResetFilters,
    onMergeSelected,
  }: Props = $props();
</script>

<article class="fill no-margin month-bar">
  <div class="row wrap month-bar-row">
    <div class="row no-margin">
      <button
        type="button"
        class="circle transparent"
        aria-label="前月"
        disabled={showAllMonths}
        onclick={() => ledgerState.shiftSelectedMonth(-1)}
      >
        <i aria-hidden="true">chevron_left</i>
      </button>
      <input
        type="month"
        aria-label="対象年月"
        class="month-input"
        disabled={showAllMonths}
        bind:value={ledgerState.selectedYearMonth}
      />
      <button
        type="button"
        class="circle transparent"
        aria-label="翌月"
        disabled={showAllMonths}
        onclick={() => ledgerState.shiftSelectedMonth(1)}
      >
        <i aria-hidden="true">chevron_right</i>
      </button>
    </div>

    <label class="switch">
      <input type="checkbox" bind:checked={showAllMonths} />
      <span>全期間表示</span>
    </label>

    <div class="max"></div>

    {#if !showAllMonths}
      <div class="row wrap no-margin month-chips">
        <span class="chip small"
          >収入 +¥{monthSummary.incomeTotal.toLocaleString()}</span
        >
        <span class="chip small"
          >支出 -¥{monthSummary.expenseTotal.toLocaleString()}</span
        >
        <span class="chip small"
          >振替 ¥{monthSummary.transferTotal.toLocaleString()}</span
        >
      </div>
    {/if}
  </div>
</article>

<article class="no-margin border filter-card">
  <div class="grid">
    <div class="s12 m4">
      <div class="field label border no-margin">
        <input
          type="search"
          id="timeline-search"
          bind:value={searchQuery}
          placeholder=" "
        />
        <label for="timeline-search" class:active={searchQuery.length > 0}>
          キーワード検索（店舗・メモ・生ログ）
        </label>
      </div>
    </div>

    <div class="s12 m2">
      <div class="field label suffix border no-margin">
        <select id="timeline-filter-type" bind:value={filterType}>
          <option value="all">すべて</option>
          <option value="expense">支出</option>
          <option value="income">収入</option>
          <option value="transfer">振替</option>
        </select>
        <label for="timeline-filter-type" class="active">種別</label>
        <i aria-hidden="true">arrow_drop_down</i>
      </div>
    </div>

    <div class="s12 m3">
      <div class="field label suffix border no-margin">
        <select id="timeline-filter-account" bind:value={filterAccountId}>
          <option value="">すべての口座</option>
          <option value={UNLINKED_ACCOUNT_FILTER_VALUE}>
            口座なし（紐付けない）
          </option>
          {#each ledgerState.sortedAccounts as account (account.id)}
            <option value={account.id}>{account.name}</option>
          {/each}
        </select>
        <label for="timeline-filter-account" class="active">口座</label>
        <i aria-hidden="true">arrow_drop_down</i>
      </div>
    </div>

    <div class="s12 m3">
      <div class="field label suffix border no-margin">
        <select id="timeline-filter-category" bind:value={filterCategoryId}>
          <option value="">すべてのカテゴリ</option>
          {#each ledgerState.getOrderedCategoriesByKind( "expense", { includeArchived: true } ) as item (item.category.id)}
            <option value={item.category.id}>[支出] {item.label}</option>
          {/each}
          {#each ledgerState.getOrderedCategoriesByKind( "income", { includeArchived: true } ) as item (item.category.id)}
            <option value={item.category.id}>[収入] {item.label}</option>
          {/each}
        </select>
        <label for="timeline-filter-category" class="active">カテゴリ</label>
        <i aria-hidden="true">arrow_drop_down</i>
      </div>
    </div>

    <div class="s12 row wrap filter-footer">
      <label class="switch">
        <input type="checkbox" bind:checked={hideTransfers} />
        <span>振替を隠す</span>
      </label>
      <span class="small-text">
        表示中: {visibleCount} / {filteredCount} 件
      </span>
      <div class="max"></div>
      {#if hasActiveFilters}
        <button
          type="button"
          class="transparent small"
          onclick={onResetFilters}
        >
          <i aria-hidden="true">filter_alt_off</i>
          <span>絞り込みを解除</span>
        </button>
      {/if}
    </div>
  </div>
</article>

{#if selectionMode}
  <article class="no-margin primary-container merge-bar">
    <div class="row wrap">
      <span class="max bold">
        {selectedCount} 件を選択中（2 件以上選択して統合できます）
      </span>
      <button
        type="button"
        class="border"
        disabled={selectedCount < 2 || isProcessing}
        onclick={() => onMergeSelected(false)}
      >
        <i aria-hidden="true">call_merge</i>
        <span>同一取引として統合</span>
      </button>
      <button
        type="button"
        class="primary"
        disabled={selectedCount < 2 || isProcessing}
        onclick={() => onMergeSelected(true)}
      >
        <i aria-hidden="true">swap_horiz</i>
        <span>口座間振替として統合</span>
      </button>
    </div>
  </article>
{/if}

<style>
  .month-bar-row {
    gap: 0.75rem;
    align-items: center;
  }

  .month-input {
    border: 1px solid var(--outline-variant);
    border-radius: 0.5rem;
    padding: 0.35rem 0.65rem;
    background: var(--surface);
    color: var(--on-surface);
  }

  .month-chips {
    gap: 0.4rem;
  }

  .filter-footer {
    gap: 0.75rem;
    align-items: center;
  }

  .merge-bar {
    position: sticky;
    top: 4rem;
    z-index: 5;
  }
</style>
