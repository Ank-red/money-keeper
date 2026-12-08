<script lang="ts">
  import { dndzone } from "svelte-dnd-action";
  import DashboardCard from "../components/widgets/DashboardCard.svelte";
  import { calculateBudgetProgress } from "../core/balance";
  import { evaluateFormula } from "../core/formulaParser";
  import type {
    Budget,
    DashboardWidgetConfig,
    DashboardWidgetType,
    Transaction,
  } from "../core/types";
  import { ledgerState } from "../states/ledgerState.svelte";
  import { routerState } from "../states/routerState.svelte";
  import { settingsState } from "../states/settingsState.svelte";
  import { transactionModal } from "../states/transactionModal.svelte";

  const flipDurationMs = $derived(
    settingsState.resolvedReducedMotion ? 0 : 200,
  );

  const WIDGET_TYPE_LABELS: Record<DashboardWidgetType, string> = {
    summary: "今月の収支サマリ",
    categories: "カテゴリ別支出",
    balances: "総資産残高",
    recent: "最近の取引",
    formula: "計算値（数式ウィジェット）",
    budget: "予算プログレス",
    calendar: "月間収支カレンダー",
  };

  const FORMULA_TEMPLATES: readonly {
    label: string;
    formula: string;
    unit: string;
  }[] = [
    {
      label: "収入20% - 食費",
      formula: "ROUND(今月の収入 * 0.2 - 食費)",
      unit: "円",
    },
    {
      label: "残余資産（総残高 - 今月の支出）",
      formula: "総残高 - 今月の支出",
      unit: "円",
    },
    {
      label: "貯蓄率 (%)",
      formula: "ROUND((今月の収入 - 今月の支出) / MAX(今月の収入, 1) * 100, 1)",
      unit: "%",
    },
  ];

  // ドラッグ中のみ一時的な並び順を保持する
  let dragOrderOverride = $state<string[] | null>(null);
  let showWidgetManager = $state(false);
  let editingWidgetId = $state<string | null>(null);
  let widgetTypeInput = $state<DashboardWidgetType>("formula");
  let widgetTitleInput = $state("");
  let widgetFormulaInput = $state("ROUND(今月の収入 * 0.2 - 食費)");
  let widgetUnitInput = $state("円");
  let widgetBudgetIdInput = $state("");
  let widgetEnabledInput = $state(true);
  let widgetFormError = $state<string | null>(null);
  let statusMessage = $state<string | null>(null);

  const orderedEnabledWidgets = $derived.by<DashboardWidgetConfig[]>(() => {
    const enabled = ledgerState.enabledWidgets;
    if (!dragOrderOverride) {
      return enabled;
    }
    const byId = new Map(enabled.map((w) => [w.id, w]));
    const list: DashboardWidgetConfig[] = [];
    for (const id of dragOrderOverride) {
      const found = byId.get(id);
      if (found) {
        list.push(found);
        byId.delete(id);
      }
    }
    for (const rem of byId.values()) {
      list.push(rem);
    }
    return list;
  });

  const formulaLivePreview = $derived(
    widgetTypeInput === "formula"
      ? evaluateFormula(widgetFormulaInput, ledgerState.formulaVariables)
      : null,
  );

  // 対象年月のカレンダーセル構築（日曜日始まり）
  const calendarCells = $derived.by(() => {
    const [yStr, mStr] = ledgerState.selectedYearMonth.split("-");
    const year = Number(yStr);
    const month = Number(mStr);
    if (!Number.isFinite(year) || !Number.isFinite(month)) {
      return [];
    }
    const firstDayOfWeek = new Date(year, month - 1, 1).getDay();
    const daysInMonth = new Date(year, month, 0).getDate();
    const dailyMap = new Map(
      ledgerState.currentMonthDailyCashflows.map((d) => [d.date, d]),
    );

    const cells: Array<{
      key: string;
      day: number | null;
      income: number;
      expense: number;
    }> = [];

    for (let i = 0; i < firstDayOfWeek; i++) {
      cells.push({ key: `pad-${i}`, day: null, income: 0, expense: 0 });
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const stats = dailyMap.get(dateStr);
      cells.push({
        key: dateStr,
        day,
        income: stats?.incomeTotal ?? 0,
        expense: stats?.expenseTotal ?? 0,
      });
    }
    return cells;
  });

  const resolveBudgetTarget = (
    widget: DashboardWidgetConfig,
  ): Budget | null => {
    if (widget.budgetId) {
      return ledgerState.budgets.find((b) => b.id === widget.budgetId) ?? null;
    }
    return ledgerState.budgets[0] ?? null;
  };

  function handleDndConsider(
    event: CustomEvent<{ items: DashboardWidgetConfig[] }>,
  ) {
    dragOrderOverride = event.detail.items.map((item) => item.id);
  }

  function handleDndFinalize(
    event: CustomEvent<{ items: DashboardWidgetConfig[] }>,
  ) {
    const enabledOrderedIds = event.detail.items.map((item) => item.id);
    const disabledIds = ledgerState.sortedWidgets
      .filter((w) => !w.enabled)
      .map((w) => w.id);
    dragOrderOverride = null;
    void ledgerState.reorderDashboardWidgets([
      ...enabledOrderedIds,
      ...disabledIds,
    ]);
  }

  function getWidgetSpanClass(type: DashboardWidgetType): string {
    if (type === "calendar") {
      return "s12 m12 l6";
    }
    if (type === "budget" || type === "categories") {
      return "s12 m6 l4";
    }
    return "s12 m6 l3";
  }

  function openNewWidgetForm(presetType: DashboardWidgetType = "formula") {
    editingWidgetId = null;
    widgetTypeInput = presetType;
    widgetTitleInput = WIDGET_TYPE_LABELS[presetType];
    widgetFormulaInput = "ROUND(今月の収入 * 0.2 - 食費)";
    widgetUnitInput = "円";
    widgetBudgetIdInput = ledgerState.budgets[0]?.id ?? "";
    widgetEnabledInput = true;
    widgetFormError = null;
    showWidgetManager = true;
  }

  function openEditWidgetForm(widget: DashboardWidgetConfig) {
    editingWidgetId = widget.id;
    widgetTypeInput = widget.type;
    widgetTitleInput = widget.title;
    widgetFormulaInput = widget.formula ?? "総残高";
    widgetUnitInput = widget.unit ?? "円";
    widgetBudgetIdInput = widget.budgetId ?? "";
    widgetEnabledInput = widget.enabled;
    widgetFormError = null;
    showWidgetManager = true;
  }

  async function handleSaveWidget(event: SubmitEvent) {
    event.preventDefault();
    widgetFormError = null;
    if (widgetTypeInput === "formula") {
      const check = evaluateFormula(
        widgetFormulaInput,
        ledgerState.formulaVariables,
      );
      if (!check.ok) {
        widgetFormError = `数式エラー: ${check.error}`;
        return;
      }
    }
    try {
      await ledgerState.saveDashboardWidget({
        id: editingWidgetId ?? undefined,
        type: widgetTypeInput,
        title: widgetTitleInput,
        enabled: widgetEnabledInput,
        formula: widgetTypeInput === "formula" ? widgetFormulaInput : undefined,
        unit: widgetTypeInput === "formula" ? widgetUnitInput : undefined,
        budgetId:
          widgetTypeInput === "budget"
            ? widgetBudgetIdInput || undefined
            : undefined,
      });
      statusMessage = editingWidgetId
        ? "ウィジェットを更新しました。"
        : "新しいウィジェットをダッシュボードに追加しました。";
      editingWidgetId = null;
      widgetTitleInput = "";
    } catch (err) {
      widgetFormError =
        err instanceof Error
          ? err.message
          : "ウィジェットの保存に失敗しました。";
    }
  }

  async function moveWidgetOrder(widgetId: string, direction: "up" | "down") {
    const ids = ledgerState.sortedWidgets.map((w) => w.id);
    const idx = ids.indexOf(widgetId);
    if (idx < 0) {
      return;
    }
    const target = direction === "up" ? idx - 1 : idx + 1;
    if (target < 0 || target >= ids.length) {
      return;
    }
    const [moved] = ids.splice(idx, 1);
    ids.splice(target, 0, moved);
    await ledgerState.reorderDashboardWidgets(ids);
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
    <div class="row no-margin">
      <button
        type="button"
        class="circle transparent"
        aria-label="前月"
        onclick={() => ledgerState.shiftSelectedMonth(-1)}
      >
        <i aria-hidden="true">chevron_left</i>
      </button>
      <span class="bold">{ledgerState.selectedYearMonth}</span>
      <button
        type="button"
        class="circle transparent"
        aria-label="翌月"
        onclick={() => ledgerState.shiftSelectedMonth(1)}
      >
        <i aria-hidden="true">chevron_right</i>
      </button>
    </div>
    <button
      type="button"
      class="border"
      onclick={() => (showWidgetManager = !showWidgetManager)}
    >
      <i aria-hidden="true">widgets</i>
      <span>{showWidgetManager ? "管理を閉じる" : "ウィジェット管理"}</span>
    </button>
    <button
      type="button"
      class="primary"
      onclick={() => transactionModal.open("expense")}
    >
      <i aria-hidden="true">add</i>
      <span>取引を追加</span>
    </button>
  </header>

  {#if ledgerState.errorMessage}
    <article class="error-container no-margin">
      <p class="no-margin">{ledgerState.errorMessage}</p>
    </article>
  {/if}

  {#if statusMessage}
    <article class="secondary-container no-margin">
      <div class="row no-margin">
        <i class="small" aria-hidden="true">check_circle</i>
        <span class="max">{statusMessage}</span>
        <button
          type="button"
          class="circle transparent small"
          aria-label="閉じる"
          onclick={() => (statusMessage = null)}
        >
          <i aria-hidden="true">close</i>
        </button>
      </div>
    </article>
  {/if}

  {#if showWidgetManager}
    <article class="no-margin border widget-manager-card">
      <div class="row wrap no-margin">
        <h5 class="max no-margin">ウィジェットの追加・編集・並び替え</h5>
        <button
          type="button"
          class="border small"
          onclick={() => openNewWidgetForm("formula")}
        >
          <i aria-hidden="true">calculate</i>
          <span>計算値</span>
        </button>
        <button
          type="button"
          class="border small"
          onclick={() => openNewWidgetForm("budget")}
        >
          <i aria-hidden="true">pie_chart</i>
          <span>予算</span>
        </button>
        <button
          type="button"
          class="border small"
          onclick={() => openNewWidgetForm("calendar")}
        >
          <i aria-hidden="true">calendar_month</i>
          <span>カレンダー</span>
        </button>
      </div>

      <form
        class="widget-form"
        onsubmit={(e) => void handleSaveWidget(e)}
        novalidate
      >
        {#if widgetFormError}
          <p class="error-text no-margin" role="alert">{widgetFormError}</p>
        {/if}

        <div class="grid no-margin">
          <div class="s12 m4">
            <div class="field label suffix border no-margin">
              <select id="widget-type-select" bind:value={widgetTypeInput}>
                <option value="formula">計算値（数式）</option>
                <option value="budget">予算プログレス</option>
                <option value="calendar">月間収支カレンダー</option>
                <option value="summary">今月の収支</option>
                <option value="categories">カテゴリ別支出</option>
                <option value="balances">総資産残高</option>
                <option value="recent">最近の取引</option>
              </select>
              <label for="widget-type-select" class="active">種別</label>
              <i aria-hidden="true">arrow_drop_down</i>
            </div>
          </div>

          <div class="s12 m5">
            <div class="field label border no-margin">
              <input
                type="text"
                id="widget-title-input"
                bind:value={widgetTitleInput}
                placeholder=" "
              />
              <label
                for="widget-title-input"
                class:active={widgetTitleInput.length > 0}
              >
                ウィジェット名
              </label>
            </div>
          </div>

          <div class="s12 m3 row middle-align">
            <label class="switch">
              <input type="checkbox" bind:checked={widgetEnabledInput} />
              <span>表示する</span>
            </label>
          </div>
        </div>

        {#if widgetTypeInput === "formula"}
          <div class="grid no-margin">
            <div class="s12 m9">
              <div class="field label border no-margin">
                <input
                  type="text"
                  id="widget-formula-input"
                  bind:value={widgetFormulaInput}
                  placeholder=" "
                />
                <label
                  for="widget-formula-input"
                  class:active={widgetFormulaInput.length > 0}
                >
                  数式（例: 今月の収入 * 0.2 - 食費）
                </label>
              </div>
            </div>
            <div class="s12 m3">
              <div class="field label border no-margin">
                <input
                  type="text"
                  id="widget-unit-input"
                  bind:value={widgetUnitInput}
                  placeholder=" "
                />
                <label
                  for="widget-unit-input"
                  class:active={widgetUnitInput.length > 0}
                >
                  単位
                </label>
              </div>
            </div>
          </div>

          <div class="row wrap no-margin formula-helpers">
            {#each FORMULA_TEMPLATES as tpl (tpl.label)}
              <button
                type="button"
                class="chip small"
                onclick={() => {
                  widgetFormulaInput = tpl.formula;
                  widgetUnitInput = tpl.unit;
                  if (!widgetTitleInput.trim()) {
                    widgetTitleInput = tpl.label;
                  }
                }}
              >
                {tpl.label}
              </button>
            {/each}
            {#if formulaLivePreview}
              <span class="small-text bold">
                {#if formulaLivePreview.ok}
                  プレビュー: {formulaLivePreview.value.toLocaleString()}
                  {widgetUnitInput}
                {:else}
                  <span class="error-text">{formulaLivePreview.error}</span>
                {/if}
              </span>
            {/if}
          </div>
        {:else if widgetTypeInput === "budget"}
          <div class="field label suffix border no-margin">
            <select id="widget-budget-select" bind:value={widgetBudgetIdInput}>
              <option value="">最初の設定予算を自動表示</option>
              {#each ledgerState.budgets as budget (budget.id)}
                <option value={budget.id}>
                  {budget.categoryId
                    ? ledgerState.getCategoryName(budget.categoryId)
                    : "全体支出"}（上限 ¥{budget.limitAmount.toLocaleString()}）
                </option>
              {/each}
            </select>
            <label for="widget-budget-select" class="active">対象予算</label>
            <i aria-hidden="true">arrow_drop_down</i>
          </div>
        {/if}

        <nav class="right-align no-margin">
          {#if editingWidgetId}
            <button
              type="button"
              class="transparent link"
              onclick={() => (editingWidgetId = null)}
            >
              編集キャンセル
            </button>
          {/if}
          <button type="submit" class="primary">
            <i aria-hidden="true">save</i>
            <span
              >{editingWidgetId
                ? "ウィジェットを更新"
                : "ウィジェットを追加"}</span
            >
          </button>
        </nav>
      </form>

      <ul class="list border no-margin">
        {#each ledgerState.sortedWidgets as widget, idx (widget.id)}
          <li class="widget-list-row">
            <div class="max">
              <div class="bold">{widget.title}</div>
              <div class="small-text">
                {WIDGET_TYPE_LABELS[widget.type]}
                {#if !widget.enabled}
                  （非表示中）
                {/if}
              </div>
            </div>
            <button
              type="button"
              class="circle transparent small"
              aria-label="上へ移動"
              disabled={idx === 0}
              onclick={() => void moveWidgetOrder(widget.id, "up")}
            >
              <i aria-hidden="true">arrow_upward</i>
            </button>
            <button
              type="button"
              class="circle transparent small"
              aria-label="下へ移動"
              disabled={idx === ledgerState.sortedWidgets.length - 1}
              onclick={() => void moveWidgetOrder(widget.id, "down")}
            >
              <i aria-hidden="true">arrow_downward</i>
            </button>
            <button
              type="button"
              class="circle transparent small"
              aria-label="編集"
              onclick={() => openEditWidgetForm(widget)}
            >
              <i aria-hidden="true">edit</i>
            </button>
            <button
              type="button"
              class="circle transparent small error-text"
              aria-label="削除"
              onclick={() => void ledgerState.deleteDashboardWidget(widget.id)}
            >
              <i aria-hidden="true">delete</i>
            </button>
          </li>
        {/each}
      </ul>
    </article>
  {/if}

  <div
    class="grid no-margin dashboard-grid"
    use:dndzone={{ items: orderedEnabledWidgets, flipDurationMs }}
    onconsider={handleDndConsider}
    onfinalize={handleDndFinalize}
  >
    {#each orderedEnabledWidgets as widget (widget.id)}
      <DashboardCard
        id={widget.id}
        title={widget.title}
        subtitle={widget.type === "summary"
          ? ledgerState.selectedYearMonth
          : undefined}
        spanClass={getWidgetSpanClass(widget.type)}
      >
        {#if widget.type === "summary"}
          {@const monthly = ledgerState.currentMonthSummary}
          <div class="widget-metrics">
            <div>
              収入: <strong class="primary-text"
                >+¥{monthly.incomeTotal.toLocaleString()}</strong
              >
            </div>
            <div>
              支出: <strong class="error-text"
                >-¥{monthly.expenseTotal.toLocaleString()}</strong
              >
            </div>
            <div>
              収支差額: <strong>¥{monthly.netAmount.toLocaleString()}</strong>
            </div>
          </div>
        {:else if widget.type === "categories"}
          {@const topCats = ledgerState.currentMonthCategoryExpenses.slice(
            0,
            3,
          )}
          {#if topCats.length === 0}
            <p class="no-margin small-text">今月の支出はまだありません。</p>
          {:else}
            <div class="widget-metrics">
              {#each topCats as cat (cat.categoryId)}
                <div class="row no-margin">
                  <span class="max small-text">{cat.categoryName}</span>
                  <span class="small-text bold">
                    ¥{cat.amount.toLocaleString()} ({cat.percentage}%)
                  </span>
                </div>
              {/each}
            </div>
          {/if}
        {:else if widget.type === "balances"}
          <div class="bold large-text">
            ¥{ledgerState.totalAssets.toLocaleString()}
          </div>
          <div class="small-text">
            有効口座 {ledgerState.activeAccounts.length} 件の合計
          </div>
        {:else if widget.type === "recent"}
          {@const recentTx = ledgerState.sortedTransactions[0]}
          {#if recentTx}
            <div class="small-text bold">{recentTx.date}</div>
            <div>
              {recentTx.payee ||
                ledgerState.getCategoryName(recentTx.categoryId)}
            </div>
            <div class="bold">{formatAmount(recentTx)}</div>
          {:else}
            <p class="no-margin small-text">まだ取引がありません。</p>
          {/if}
        {:else if widget.type === "formula"}
          {@const evalRes = evaluateFormula(
            widget.formula ?? "",
            ledgerState.formulaVariables,
          )}
          {#if evalRes.ok}
            <div class="bold large-text">
              {evalRes.value.toLocaleString()}
              {widget.unit ?? ""}
            </div>
            <div class="small-text formula-caption">{widget.formula}</div>
          {:else}
            <div class="error-text small-text">{evalRes.error}</div>
          {/if}
        {:else if widget.type === "budget"}
          {@const targetBudget = resolveBudgetTarget(widget)}
          {#if !targetBudget}
            <div class="small-text">
              予算が未設定です。
              <button
                type="button"
                class="transparent small"
                onclick={() => routerState.navigate("settings")}
              >
                設定で予算を追加
              </button>
            </div>
          {:else}
            {@const progress = calculateBudgetProgress(
              targetBudget,
              ledgerState.transactions,
              ledgerState.selectedYearMonth,
            )}
            <div class="widget-metrics">
              <div class="row no-margin">
                <span class="max small-text">
                  {targetBudget.categoryId
                    ? ledgerState.getCategoryName(targetBudget.categoryId)
                    : "全体支出予算"}
                </span>
                <span
                  class="small-text bold"
                  class:error-text={progress.isOverBudget}
                >
                  {progress.usagePercent}%
                </span>
              </div>
              <progress
                class:error={progress.isOverBudget}
                value={Math.min(progress.usagePercent, 100)}
                max="100"
              ></progress>
              <div class="small-text">
                使用 ¥{progress.spentAmount.toLocaleString()} / 上限 ¥{progress.limitAmount.toLocaleString()}
                （残り ¥{progress.remainingAmount.toLocaleString()}）
              </div>
            </div>
          {/if}
        {:else if widget.type === "calendar"}
          <div class="calendar-weekdays">
            <span>日</span><span>月</span><span>火</span><span>水</span>
            <span>木</span><span>金</span><span>土</span>
          </div>
          <div class="calendar-grid">
            {#each calendarCells as cell (cell.key)}
              <div class="calendar-cell" class:empty={cell.day === null}>
                {#if cell.day !== null}
                  <div class="calendar-day">{cell.day}</div>
                  {#if cell.income > 0}
                    <div class="calendar-inc">
                      +{cell.income.toLocaleString()}
                    </div>
                  {/if}
                  {#if cell.expense > 0}
                    <div class="calendar-exp">
                      -{cell.expense.toLocaleString()}
                    </div>
                  {/if}
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      </DashboardCard>
    {/each}
  </div>

  <article class="no-margin transactions-section">
    <div class="row no-margin">
      <h5 class="max no-margin">最近の取引履歴</h5>
      <button
        type="button"
        class="transparent small"
        onclick={() => routerState.navigate("timeline")}
      >
        <span>タイムラインですべて見る</span>
        <i aria-hidden="true">arrow_forward</i>
      </button>
    </div>
    {#if ledgerState.sortedTransactions.length === 0}
      <p class="empty-message">
        まだ取引がありません。右上の「取引を追加」ボタンから登録できます。
      </p>
    {:else}
      <ul class="list border transactions-list">
        {#each ledgerState.sortedTransactions.slice(0, 10) as transaction (transaction.id)}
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
              aria-label="この取引を編集"
              onclick={() => transactionModal.openEdit(transaction)}
            >
              <i aria-hidden="true">edit</i>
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
    gap: 0.5rem;
  }

  .widget-manager-card {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .widget-form {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .formula-helpers {
    gap: 0.4rem;
    align-items: center;
  }

  .formula-caption {
    opacity: 0.7;
    margin-block-start: 0.25rem;
  }

  .widget-metrics {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .widget-list-row {
    gap: 0.35rem;
  }

  .calendar-weekdays,
  .calendar-grid {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 0.25rem;
  }

  .calendar-weekdays span {
    text-align: center;
    font-size: 0.75rem;
    opacity: 0.7;
  }

  .calendar-cell {
    min-block-size: 2.75rem;
    padding: 0.2rem;
    border-radius: 0.35rem;
    background-color: var(--surface-container-low);
    font-size: 0.68rem;
    min-inline-size: 0;
    overflow: hidden;
  }

  .calendar-cell.empty {
    background-color: transparent;
  }

  .calendar-day {
    font-weight: 700;
  }

  .calendar-inc {
    color: var(--primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .calendar-exp {
    color: var(--error);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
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
