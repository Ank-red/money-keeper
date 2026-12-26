<script lang="ts">
  /** 取引タイムライン画面（月別絞り込み・インライン編集・生ログ展開・手動分割／統合） */
  import FieldCategoryCreator from "../components/FieldCategoryCreator.svelte";
  import TimelineControls from "./TimelineControls.svelte";
  import TimelineRawEventsDrawer from "./TimelineRawEventsDrawer.svelte";
  import {
    formatTransactionAccountLabel,
    formatTransactionAmount,
    getVisibleDescription,
    getVisibleViaAccounts as resolveVisibleViaAccounts,
    RECONCILIATION_BADGE,
  } from "../core/transactionDisplay.ts";
  import { calculateMonthlySummary } from "../core/balance.ts";
  import type {
    Category,
    Transaction,
    TransactionType,
  } from "../core/types.ts";
  import { UNLINKED_ACCOUNT_FILTER_VALUE } from "../core/types.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";
  import { transactionModal } from "../states/transactionDialogState.svelte.ts";

  const INITIAL_RENDER_LIMIT = 80;
  const RENDER_STEP = 80;

  let showAllMonths = $state(false);
  let hideTransfers = $state(false);
  let searchQuery = $state("");
  let filterType = $state<"all" | TransactionType>("all");
  let filterAccountId = $state("");
  let filterCategoryId = $state("");

  /** インラインカテゴリ編集を展開している 1 行の取引 ID（常時 `<select>` マウントを回避） */
  let editingCategoryTxId = $state<string | null>(null);
  let addingCategoryForTxId = $state<string | null>(null);
  let editingMemoTxId = $state<string | null>(null);
  let editingMemoText = $state("");

  /** 段階的描画の表示件数上限 */
  let visibleLimit = $state(INITIAL_RENDER_LIMIT);
  let sentinelEl = $state<HTMLDivElement | null>(null);

  let expandedTxIds = $state<Set<string>>(new Set());
  let selectedTxIds = $state<Set<string>>(new Set());
  let selectionMode = $state(false);
  let statusMessage = $state<string | null>(null);
  let isProcessing = $state(false);

  const monthSummary = $derived(
    calculateMonthlySummary(
      ledgerState.transactions,
      ledgerState.selectedYearMonth,
    ),
  );

  function matchesTimelineAccountFilter(
    tx: Transaction,
    targetAccountId: string,
  ): boolean {
    if (!targetAccountId) return true;
    if (targetAccountId === UNLINKED_ACCOUNT_FILTER_VALUE) {
      return tx.accountId === null || tx.toAccountId === null;
    }
    return (
      tx.accountId === targetAccountId || tx.toAccountId === targetAccountId
    );
  }

  function matchesTimelineSearchQuery(tx: Transaction, query: string): boolean {
    if (!query) return true;
    const rawEvents = ledgerState.getRawEventsForTransaction(tx);
    const haystack = [
      tx.payee,
      tx.description,
      tx.subCategory ?? "",
      ledgerState.getAccountName(tx.accountId),
      tx.toAccountId !== undefined
        ? ledgerState.getAccountName(tx.toAccountId)
        : "",
      tx.categoryId ? ledgerState.getCategoryName(tx.categoryId) : "",
      String(tx.amount),
      ...(tx.reconciliationMeta?.viaAccounts ?? []),
      ...rawEvents.map(
        (ev) =>
          `${ev.payee ?? ""} ${ev.description} ${ev.source} ${ev.externalId ?? ""}`,
      ),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  }

  const filteredTransactions = $derived.by<Transaction[]>(() => {
    const query = searchQuery.trim().toLowerCase();
    return ledgerState.sortedTransactions.filter((tx) => {
      if (
        !showAllMonths &&
        !tx.date.startsWith(`${ledgerState.selectedYearMonth}-`)
      ) {
        return false;
      }
      if (hideTransfers && tx.type === "transfer") {
        return false;
      }
      if (filterType !== "all" && tx.type !== filterType) {
        return false;
      }
      if (!matchesTimelineAccountFilter(tx, filterAccountId)) {
        return false;
      }
      if (filterCategoryId && tx.categoryId !== filterCategoryId) {
        return false;
      }
      return matchesTimelineSearchQuery(tx, query);
    });
  });

  const visibleTransactions = $derived<Transaction[]>(
    filteredTransactions.slice(0, visibleLimit),
  );

  const hasMoreTransactions = $derived(
    filteredTransactions.length > visibleLimit,
  );

  // 絞り込み条件や対象月が変わったら描画件数を初期値へ戻す
  $effect(() => {
    void showAllMonths;
    void hideTransfers;
    void searchQuery;
    void filterType;
    void filterAccountId;
    void filterCategoryId;
    void ledgerState.selectedYearMonth;
    visibleLimit = INITIAL_RENDER_LIMIT;
  });

  // 末尾センチネル要素の IntersectionObserver で段階的描画を進める
  $effect(() => {
    const el = sentinelEl;
    if (!el || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          visibleLimit = Math.min(
            filteredTransactions.length,
            visibleLimit + RENDER_STEP,
          );
        }
      },
      { rootMargin: "240px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  });

  const toggleExpandRawEvents = (txId: string) => {
    const next = new Set(expandedTxIds);
    if (next.has(txId)) {
      next.delete(txId);
    } else {
      next.add(txId);
    }
    expandedTxIds = next;
  };

  const toggleSelection = (txId: string) => {
    const next = new Set(selectedTxIds);
    if (next.has(txId)) {
      next.delete(txId);
    } else {
      next.add(txId);
    }
    selectedTxIds = next;
  };

  const toggleSelectionMode = () => {
    selectionMode = !selectionMode;
    if (!selectionMode) {
      selectedTxIds = new Set();
    }
  };

  const handleSplit = async (txId: string) => {
    if (isProcessing) {
      return;
    }
    isProcessing = true;
    statusMessage = null;
    try {
      const splitted = await ledgerState.splitTransactionById(txId);
      statusMessage = `統合を解除し、${splitted.length} 件の個別取引へ分割しました（元の生ログは保持されています）。`;
    } catch (err) {
      statusMessage =
        err instanceof Error ? err.message : "分割処理に失敗しました。";
    } finally {
      isProcessing = false;
    }
  };

  const handleMergeSelected = async (asTransfer: boolean) => {
    if (isProcessing || selectedTxIds.size < 2) {
      return;
    }
    isProcessing = true;
    statusMessage = null;
    try {
      await ledgerState.mergeTransactionsByIds(
        Array.from(selectedTxIds),
        asTransfer,
      );
      statusMessage = asTransfer
        ? `${selectedTxIds.size} 件の取引を口座間振替として統合しました。`
        : `${selectedTxIds.size} 件の取引を 1 件へ統合しました。`;
      selectedTxIds = new Set();
      selectionMode = false;
    } catch (err) {
      statusMessage =
        err instanceof Error ? err.message : "統合処理に失敗しました。";
    } finally {
      isProcessing = false;
    }
  };

  const handleAutoReconcile = async () => {
    if (isProcessing) {
      return;
    }
    isProcessing = true;
    statusMessage = null;
    try {
      const res = await ledgerState.reconcileExistingTransactions();
      statusMessage = `自動名寄せ完了: 重複統合 ${res.duplicatesMergedCount} 件 / 振替・連鎖統合 ${res.transferChainsMergedCount} 件`;
    } catch (err) {
      statusMessage =
        err instanceof Error ? err.message : "自動名寄せに失敗しました。";
    } finally {
      isProcessing = false;
    }
  };

  const hasActiveFilters = $derived(
    hideTransfers ||
      searchQuery.trim().length > 0 ||
      filterType !== "all" ||
      filterAccountId.length > 0 ||
      filterCategoryId.length > 0,
  );

  const resetFilters = () => {
    hideTransfers = false;
    searchQuery = "";
    filterType = "all";
    filterAccountId = "";
    filterCategoryId = "";
  };

  const handleQuickCategoryChange = async (
    tx: Transaction,
    nextCategoryId: string,
  ) => {
    try {
      await ledgerState.quickUpdateTransaction(tx.id, {
        categoryId: nextCategoryId || undefined,
      });
      editingCategoryTxId = null;
      addingCategoryForTxId = null;
      statusMessage = `「${tx.payee || tx.date}」のカテゴリを「${ledgerState.getCategoryName(nextCategoryId || undefined)}」に変更しました。`;
    } catch (err) {
      statusMessage =
        err instanceof Error ? err.message : "カテゴリの変更に失敗しました。";
    }
  };

  const handleInlineCategoryCreatedForTx = async (
    tx: Transaction,
    created: Category,
  ) => {
    addingCategoryForTxId = null;
    await handleQuickCategoryChange(tx, created.id);
  };

  const startMemoEdit = (tx: Transaction) => {
    editingMemoTxId = tx.id;
    editingMemoText = tx.description;
  };

  const saveMemoEdit = async (tx: Transaction) => {
    try {
      await ledgerState.quickUpdateTransaction(tx.id, {
        description: editingMemoText,
      });
      editingMemoTxId = null;
      editingMemoText = "";
      statusMessage = "メモを更新しました。";
    } catch (err) {
      statusMessage =
        err instanceof Error ? err.message : "メモの更新に失敗しました。";
    }
  };

  const formatAmount = formatTransactionAmount;
  const formatAccountLabel = (tx: Transaction): string =>
    formatTransactionAccountLabel(tx, (id) => ledgerState.getAccountName(id));
  const getVisibleViaAccounts = (tx: Transaction): string[] =>
    resolveVisibleViaAccounts(tx, (id) => ledgerState.getAccountName(id));
</script>

<section id="page-timeline" class="timeline-page">
  <header class="timeline-header">
    <h3 class="no-margin timeline-title">タイムライン</h3>
    <div class="timeline-header-actions">
      <button
        type="button"
        class="border small"
        disabled={isProcessing}
        onclick={() => void handleAutoReconcile()}
      >
        <i aria-hidden="true">merge_type</i>
        <span>自動名寄せ実行</span>
      </button>
      <button
        type="button"
        class="small"
        class:primary={selectionMode}
        class:border={!selectionMode}
        onclick={toggleSelectionMode}
      >
        <i aria-hidden="true">checklist</i>
        <span>{selectionMode ? "選択モード終了" : "手動再統合"}</span>
      </button>
      <button
        type="button"
        class="primary small"
        onclick={() => transactionModal.open("expense")}
      >
        <i aria-hidden="true">add</i>
        <span>取引を追加</span>
      </button>
    </div>
  </header>

  <TimelineControls
    bind:showAllMonths
    bind:hideTransfers
    bind:searchQuery
    bind:filterType
    bind:filterAccountId
    bind:filterCategoryId
    {monthSummary}
    visibleCount={visibleTransactions.length}
    filteredCount={filteredTransactions.length}
    {hasActiveFilters}
    {selectionMode}
    selectedCount={selectedTxIds.size}
    {isProcessing}
    onResetFilters={resetFilters}
    onMergeSelected={(asTransfer) => void handleMergeSelected(asTransfer)}
  />

  {#if statusMessage}
    <article class="no-margin secondary-container">
      <div class="row">
        <i class="small" aria-hidden="true">info</i>
        <span class="max">{statusMessage}</span>
        <button
          type="button"
          class="circle transparent small"
          aria-label="通知を閉じる"
          onclick={() => (statusMessage = null)}
        >
          <i aria-hidden="true">close</i>
        </button>
      </div>
    </article>
  {/if}

  {#if filteredTransactions.length === 0}
    <article class="no-margin center-align">
      <p>条件に一致する取引はありません。</p>
    </article>
  {:else}
    <div class="timeline-list">
      {#each visibleTransactions as tx (tx.id)}
        {@const rawEvents = expandedTxIds.has(tx.id)
          ? ledgerState.getRawEventsForTransaction(tx)
          : []}
        {@const isExpanded = expandedTxIds.has(tx.id)}
        {@const rawCount = tx.rawEventIds.length}
        {@const isConsolidated =
          rawCount > 1 || tx.reconciliationKind !== undefined}
        {@const visibleDesc = getVisibleDescription(tx)}
        {@const visibleViaAccounts = getVisibleViaAccounts(tx)}
        <article class="no-margin border tx-card">
          <div class="tx-header-row">
            {#if selectionMode}
              <label class="checkbox tx-select-checkbox">
                <input
                  type="checkbox"
                  aria-label={`${tx.date} ${tx.payee || ledgerState.getCategoryName(tx.categoryId)} ${formatAmount(tx)} を統合対象に選択`}
                  checked={selectedTxIds.has(tx.id)}
                  onchange={() => toggleSelection(tx.id)}
                />
                <span></span>
              </label>
            {/if}

            <div class="tx-title-line">
              <span class="bold">{tx.date}</span>
              <span>・</span>
              {#if tx.type === "transfer"}
                <span class="bold">口座間振替</span>
              {:else if editingCategoryTxId === tx.id}
                {@const orderedCats = ledgerState.getOrderedCategoriesByKind(
                  tx.type === "income" ? "income" : "expense",
                )}
                <div class="quick-category-controls">
                  <div
                    class="field suffix border small quick-category-field no-margin"
                  >
                    <select
                      class="quick-category-select"
                      aria-label={`${tx.date} ${tx.payee || "取引"} のカテゴリを変更`}
                      value={tx.categoryId ?? ""}
                      onchange={(e) =>
                        void handleQuickCategoryChange(
                          tx,
                          (e.currentTarget as HTMLSelectElement).value,
                        )}
                    >
                      <option value="">未分類</option>
                      {#each orderedCats as item (item.category.id)}
                        <option value={item.category.id}>
                          {item.depth === 1 ? `　└ ${item.label}` : item.label}
                        </option>
                      {/each}
                    </select>
                    <i aria-hidden="true">arrow_drop_down</i>
                  </div>
                  <button
                    type="button"
                    class="border small"
                    onclick={() =>
                      (addingCategoryForTxId =
                        addingCategoryForTxId === tx.id ? null : tx.id)}
                  >
                    <i aria-hidden="true">add</i>
                    <span>新規</span>
                  </button>
                  <button
                    type="button"
                    class="transparent circle small"
                    aria-label="カテゴリ編集を閉じる"
                    onclick={() => {
                      editingCategoryTxId = null;
                      addingCategoryForTxId = null;
                    }}
                  >
                    <i aria-hidden="true">close</i>
                  </button>
                </div>
              {:else}
                <button
                  type="button"
                  class="transparent small category-pill-btn"
                  aria-label={`${tx.date} ${tx.payee || "取引"} のカテゴリを変更（現在: ${ledgerState.getCategoryName(tx.categoryId)}）`}
                  onclick={() => (editingCategoryTxId = tx.id)}
                >
                  <span class="bold"
                    >{ledgerState.getCategoryName(tx.categoryId)}</span
                  >
                  <i class="tiny" aria-hidden="true">arrow_drop_down</i>
                </button>
              {/if}
              {#if tx.subCategory}
                <span class="chip small">{tx.subCategory}</span>
              {/if}
              {#if tx.excludeFromSummary}
                <span class="chip small">集計対象外</span>
              {/if}
              {#if tx.reconciliationKind}
                <span class="chip small fill">
                  {RECONCILIATION_BADGE[tx.reconciliationKind] ?? "統合"}
                </span>
              {/if}
              {#if rawCount > 1}
                <span class="chip small">
                  生ログ {rawCount} 件
                </span>
              {/if}
              {#if tx.skipAutoReconcile}
                <span class="chip small">手動分割済み</span>
              {/if}
            </div>

            <div
              class="bold large-text tx-amount"
              class:error-text={tx.type === "expense"}
              class:primary-text={tx.type === "income"}
            >
              {formatAmount(tx)}
            </div>
          </div>

          {#if addingCategoryForTxId === tx.id && tx.type !== "transfer"}
            <div class="tx-inline-creator">
              <FieldCategoryCreator
                kind={tx.type === "income" ? "income" : "expense"}
                compact
                onCreated={(cat) =>
                  void handleInlineCategoryCreatedForTx(tx, cat)}
                onCancel={() => (addingCategoryForTxId = null)}
              />
            </div>
          {/if}

          <div class="tx-detail-line">
            <span>{formatAccountLabel(tx)}</span>
            {#if visibleViaAccounts.length > 0}
              <span class="via-meta">
                ［経由: {visibleViaAccounts.join(" → ")}］
              </span>
            {/if}
            {#if tx.reconciliationMeta?.discountAmount && tx.reconciliationMeta.discountAmount > 0}
              <span class="discount-meta">
                （元額 ¥{(
                  tx.reconciliationMeta.originalAmount ??
                  tx.amount + tx.reconciliationMeta.discountAmount
                ).toLocaleString()} / 割引 -¥{tx.reconciliationMeta.discountAmount.toLocaleString()}）
              </span>
            {/if}
            {#if tx.payee}
              <span> / {tx.payee}</span>
            {/if}
            {#if editingMemoTxId === tx.id}
              <span class="inline-memo-editor">
                <input
                  type="text"
                  class="inline-memo-input"
                  aria-label="メモを編集"
                  bind:value={editingMemoText}
                  onkeydown={(e) => {
                    if (e.key === "Enter") {
                      void saveMemoEdit(tx);
                    } else if (e.key === "Escape") {
                      editingMemoTxId = null;
                    }
                  }}
                />
                <button
                  type="button"
                  class="transparent small"
                  onclick={() => void saveMemoEdit(tx)}
                >
                  保存
                </button>
                <button
                  type="button"
                  class="transparent small"
                  onclick={() => (editingMemoTxId = null)}
                >
                  取消
                </button>
              </span>
            {:else}
              {#if visibleDesc}
                <span>（{visibleDesc}）</span>
              {/if}
              <button
                type="button"
                class="transparent small memo-trigger"
                aria-label="メモを素早く編集"
                onclick={() => startMemoEdit(tx)}
              >
                <i class="tiny" aria-hidden="true">sticky_note_2</i>
                <span>{visibleDesc ? "メモ編集" : "メモ追加"}</span>
              </button>
            {/if}
          </div>

          <div class="tx-footer-row">
            <button
              type="button"
              class="transparent small"
              aria-expanded={isExpanded}
              onclick={() => toggleExpandRawEvents(tx.id)}
            >
              <i aria-hidden="true"
                >{isExpanded ? "expand_less" : "expand_more"}</i
              >
              <span>生ログ ({rawCount})</span>
            </button>

            {#if isConsolidated && rawCount > 1}
              <button
                type="button"
                class="transparent small"
                disabled={isProcessing}
                onclick={() => void handleSplit(tx.id)}
              >
                <i aria-hidden="true">call_split</i>
                <span>統合解除</span>
              </button>
            {/if}

            <button
              type="button"
              class="circle transparent small"
              aria-label="取引を編集"
              onclick={() => transactionModal.openEdit(tx)}
            >
              <i aria-hidden="true">edit</i>
            </button>
          </div>

          {#if isExpanded}
            <TimelineRawEventsDrawer rawEventIds={tx.rawEventIds} {rawEvents} />
          {/if}
        </article>
      {/each}

      {#if hasMoreTransactions}
        <div bind:this={sentinelEl} class="load-more-sentinel center-align">
          <button
            type="button"
            class="border"
            onclick={() =>
              (visibleLimit = Math.min(
                filteredTransactions.length,
                visibleLimit + RENDER_STEP,
              ))}
          >
            <i aria-hidden="true">expand_more</i>
            <span>
              さらに表示（残り {filteredTransactions.length -
                visibleTransactions.length} 件）
            </span>
          </button>
        </div>
      {/if}
    </div>
  {/if}
</section>

<style>
  .timeline-page {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .timeline-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    padding: 0;
    min-block-size: auto;
    gap: 0.75rem;
  }

  .timeline-title {
    flex: 1 0 auto;
    white-space: nowrap;
  }

  .timeline-header-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  .timeline-list {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
  }

  .tx-card {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    min-inline-size: 0;
  }

  .tx-header-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.5rem;
    min-inline-size: 0;
  }

  .tx-select-checkbox {
    flex-shrink: 0;
    margin-block-start: 0.1rem;
  }

  .tx-title-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem;
    flex: 1 1 auto;
    min-inline-size: 0;
  }

  .tx-detail-line {
    inline-size: 100%;
    min-inline-size: 0;
    font-size: 0.9rem;
    line-height: 1.5;
    opacity: 0.9;
    overflow-wrap: anywhere;
  }

  .via-meta,
  .discount-meta {
    font-size: 0.82rem;
    opacity: 0.85;
  }

  .tx-amount {
    flex-shrink: 0;
    white-space: nowrap;
    margin-inline-start: auto;
  }

  .tx-footer-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 0.25rem;
    padding-block-start: 0.2rem;
    border-top: 1px solid var(--outline-variant);
  }

  .category-pill-btn {
    padding-inline: 0.45rem;
    min-block-size: 1.75rem;
    border: 1px solid var(--outline-variant);
    border-radius: 0.5rem;
  }

  .quick-category-controls {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem;
  }

  .quick-category-field {
    min-inline-size: 9rem;
    max-inline-size: 14rem;
  }

  .quick-category-select {
    font: inherit;
    font-weight: 700;
  }

  .tx-inline-creator {
    margin-block: 0.25rem;
  }

  .inline-memo-editor {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    margin-inline-start: 0.35rem;
  }

  .inline-memo-input {
    font: inherit;
    padding: 0.15rem 0.45rem;
    border-radius: 0.375rem;
    border: 1px solid var(--outline);
    background-color: var(--surface);
    color: var(--on-surface);
    inline-size: 12rem;
  }

  .memo-trigger {
    padding-inline: 0.35rem;
    min-block-size: 1.5rem;
    font-size: 0.75rem;
    opacity: 0.78;
  }

  .load-more-sentinel {
    padding-block: 0.75rem;
  }
</style>
