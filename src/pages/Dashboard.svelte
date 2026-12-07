<script lang="ts">
  import { dndzone } from "svelte-dnd-action";
  import DashboardCard from "../components/widgets/DashboardCard.svelte";
  import { DEFAULT_DASHBOARD_ORDER, type Transaction } from "../core/types";
  import { ledgerState } from "../states/ledgerState.svelte";
  import { settingsState } from "../states/settingsState.svelte";
  import { transactionModal } from "../states/transactionModal.svelte";

  interface DashboardItem {
    id: string;
    title: string;
    content: string;
  }

  const flipDurationMs = 200;

  // ドラッグ中のみ一時的な並び順を保持する
  let dragOrderOverride = $state<string[] | null>(null);

  const cardContents = $derived.by<Record<string, DashboardItem>>(() => {
    const monthly = ledgerState.currentMonthSummary;
    const topCategory = ledgerState.currentMonthCategoryExpenses[0];
    const recent = ledgerState.sortedTransactions[0];

    return {
      summary: {
        id: "summary",
        title: `今月の収支 (${monthly.yearMonth})`,
        content: `収入: ¥${monthly.incomeTotal.toLocaleString()} / 支出: ¥${monthly.expenseTotal.toLocaleString()}`,
      },
      categories: {
        id: "categories",
        title: "カテゴリ別支出",
        content: topCategory
          ? `最多: ${topCategory.categoryName} ¥${topCategory.amount.toLocaleString()} (${topCategory.percentage}%)`
          : "今月の支出はまだありません",
      },
      balances: {
        id: "balances",
        title: "総資産残高",
        content: `¥${ledgerState.totalAssets.toLocaleString()}（${ledgerState.activeAccounts.length} 口座）`,
      },
      recent: {
        id: "recent",
        title: "最近の取引",
        content: recent
          ? `${recent.date} ${recent.payee || ledgerState.getCategoryName(recent.categoryId)} ¥${recent.amount.toLocaleString()}`
          : "まだ取引が登録されていません",
      },
    };
  });

  const dashboardItems = $derived.by<DashboardItem[]>(() => {
    const order = dragOrderOverride ?? settingsState.dashboardOrder;
    const orderedIds = [
      ...order.filter((id) => id in cardContents),
      ...DEFAULT_DASHBOARD_ORDER.filter((id) => !order.includes(id)),
    ];
    return orderedIds.map((id) => cardContents[id]);
  });

  function handleDndConsider(event: CustomEvent<{ items: DashboardItem[] }>) {
    dragOrderOverride = event.detail.items.map((item) => item.id);
  }

  function handleDndFinalize(event: CustomEvent<{ items: DashboardItem[] }>) {
    const orderedIds = event.detail.items.map((item) => item.id);
    dragOrderOverride = null;
    void settingsState.setDashboardOrder(orderedIds);
  }

  function formatAmount(tx: Transaction): string {
    const prefix =
      tx.type === "expense" ? "-" : tx.type === "income" ? "+" : "⇄ ";
    return `${prefix}¥${tx.amount.toLocaleString()}`;
  }

  function formatAccountLabel(tx: Transaction): string {
    const fromName = ledgerState.getAccountName(tx.accountId);
    if (tx.type === "transfer") {
      return `${fromName} → ${ledgerState.getAccountName(tx.toAccountId)}`;
    }
    return fromName;
  }
</script>

<section id="page-home" class="dashboard-page">
  <header class="row wrap no-margin dashboard-header">
    <h3 class="max no-margin">ダッシュボード</h3>
    <button
      type="button"
      class="primary"
      onclick={() => transactionModal.open("expense")}
    >
      <i>add</i>
      <span>取引を追加</span>
    </button>
  </header>

  {#if ledgerState.errorMessage}
    <article class="error-container no-margin">
      <p class="no-margin">{ledgerState.errorMessage}</p>
    </article>
  {/if}

  <div
    class="grid no-margin dashboard-grid"
    use:dndzone={{ items: dashboardItems, flipDurationMs }}
    onconsider={handleDndConsider}
    onfinalize={handleDndFinalize}
  >
    {#each dashboardItems as item (item.id)}
      <DashboardCard title={item.title} content={item.content} id={item.id} />
    {/each}
  </div>

  <article class="no-margin transactions-section">
    <h5 class="no-margin">取引履歴</h5>
    {#if ledgerState.sortedTransactions.length === 0}
      <p class="empty-message">
        まだ取引がありません。右上の「取引を追加」ボタンから登録できます。
      </p>
    {:else}
      <ul class="list border transactions-list">
        {#each ledgerState.sortedTransactions as transaction (transaction.id)}
          <li class="transaction-row">
            <div class="max transaction-meta">
              <div class="bold">
                {transaction.date}
                {#if transaction.type !== "transfer"}
                  ・{ledgerState.getCategoryName(transaction.categoryId)}
                {:else}
                  ・口座間振替
                {/if}
              </div>
              <div>
                <span>{formatAccountLabel(transaction)}</span>
                {#if transaction.payee}
                  <span> / {transaction.payee}</span>
                {/if}
                {#if transaction.description}
                  <span>（{transaction.description}）</span>
                {/if}
              </div>
            </div>
            <span
              class="bold transaction-amount"
              class:error-text={transaction.type === "expense"}
              class:primary-text={transaction.type === "income"}
            >
              {formatAmount(transaction)}
            </span>
            <button
              type="button"
              class="circle transparent"
              aria-label="この取引を削除"
              onclick={() => void ledgerState.deleteTransaction(transaction.id)}
            >
              <i>delete</i>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </article>
</section>

<style lang="scss">
  .dashboard-page {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }

  .dashboard-header {
    padding: 0;
    min-block-size: auto;
    gap: 0.75rem;
  }

  .empty-message {
    margin-block-start: 0.75rem;
  }

  .transactions-list {
    margin-block-start: 0.75rem;
  }

  .transaction-row {
    gap: 0.75rem;
  }

  .transaction-meta {
    min-inline-size: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .transaction-amount {
    white-space: nowrap;
  }
</style>
