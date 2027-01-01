<script lang="ts">
  import { normalizeFormulaIdentifierKey } from "../core/balance.ts";
  import type { MarkdownBlockData } from "../core/markdown.ts";
  import { renderSafeMarkdown } from "../core/markdown.ts";
  import type {
    CustomPage,
    MarkdownWidget,
    MarkdownWidgetSpan,
  } from "../core/types.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";
  import { routerState } from "../states/routerState.svelte.ts";
  /** Markdown ウィジェット式カスタムページ（初期画面「ホーム」含む）の表示・編集ビュー */
  import CustomPageEditor from "./CustomPageEditor.svelte";

  const FORMULA_SNIPPETS: readonly string[] = [
    "{{使える残高}}",
    "{{総残高}}",
    "{{今月の収入}}",
    "{{今月の支出}}",
    "{{今月の収支}}",
    "{{ROUND(今月の収入 * 0.2 - 食費)}}",
  ];

  const accountFormulaSnippets = $derived(
    ledgerState.visibleAccountBalances
      .map((item) => {
        const key = normalizeFormulaIdentifierKey(item.accountName);
        if (!key) {
          return null;
        }
        return {
          accountId: item.accountId,
          label: item.accountName,
          snippet: `{{残高_${key}}}`,
        };
      })
      .filter(
        (
          entry,
        ): entry is { accountId: string; label: string; snippet: string } =>
          entry !== null,
      ),
  );

  const BLOCK_SNIPPETS: readonly { label: string; snippet: string }[] = [
    { label: "今月の収支", snippet: "{{ブロック:今月の収支}}" },
    { label: "カテゴリ別支出", snippet: "{{ブロック:カテゴリ別支出}}" },
    { label: "口座残高", snippet: "{{ブロック:口座残高}}" },
    { label: "最近の取引(5)", snippet: "{{ブロック:最近の取引(5)}}" },
    { label: "予算", snippet: "{{ブロック:予算}}" },
    { label: "カレンダー", snippet: "{{ブロック:カレンダー}}" },
  ];

  let isEditing = $state(false);
  let isCreatingNew = $state(false);
  let confirmingDeleteId = $state<string | null>(null);

  let titleInput = $state("");
  let slugInput = $state("");
  let iconInput = $state("article");
  let widgetsDraft = $state<MarkdownWidget[]>([]);
  let formError = $state<string | null>(null);
  let statusMessage = $state<string | null>(null);

  const requestedSlug = $derived.by(() => {
    if (routerState.currentPath.startsWith("pages/")) {
      return routerState.currentPath.slice("pages/".length);
    }
    return "";
  });

  const activePage = $derived.by<CustomPage | null>(() => {
    const pages = ledgerState.sortedCustomPages;
    if (pages.length === 0) {
      return null;
    }
    if (requestedSlug) {
      const matched = pages.find((p) => p.slug === requestedSlug);
      if (matched) {
        return matched;
      }
    }
    return pages[0] ?? null;
  });

  const activeVisibleWidgets = $derived<MarkdownWidget[]>(
    activePage
      ? [...activePage.widgets]
          .filter((widget) => widget.enabled)
          .sort((a, b) => a.sortOrder - b.sortOrder)
      : [],
  );

  const blockData = $derived<MarkdownBlockData>({
    yearMonth: ledgerState.selectedYearMonth,
    monthlySummary: ledgerState.currentMonthSummary,
    categoryExpenses: ledgerState.currentMonthCategoryExpenses,
    accountBalances: ledgerState.accountBalances,
    totalAssets: ledgerState.totalAssets,
    spendableBalance: ledgerState.spendableBalance,
    recentTransactions: ledgerState.sortedTransactions,
    budgetProgresses: ledgerState.currentMonthBudgetProgresses,
    dailyCashflows: ledgerState.currentMonthDailyCashflows,
    categoriesById: ledgerState.categoriesById,
    accountsById: ledgerState.accountsById,
  });

  const getSpanClass = (span: MarkdownWidgetSpan): string => {
    if (span === "third") {
      return "s12 m6 l4";
    }
    if (span === "half") {
      return "s12 m6 l6";
    }
    return "s12";
  };

  const renderWidgetHtml = (markdown: string): string =>
    renderSafeMarkdown(markdown, {
      formulaVariables: ledgerState.formulaVariables,
      blockData,
      basePath: import.meta.env.BASE_URL,
    });

  const createEmptyWidget = (sortOrder: number): MarkdownWidget => ({
    id: crypto.randomUUID(),
    title: "新しいウィジェット",
    span: "half",
    markdown:
      "- 現在の総残高: **{{総残高}} 円**\n- 今月の支出: **{{今月の支出}} 円**",
    sortOrder,
    enabled: true,
  });

  const startCreate = () => {
    isCreatingNew = true;
    isEditing = true;
    confirmingDeleteId = null;
    titleInput = "新しいカスタムページ";
    slugInput = `page-${ledgerState.customPages.length + 1}`;
    iconInput = "article";
    widgetsDraft = [
      {
        id: crypto.randomUUID(),
        title: "今月のサマリー",
        span: "full",
        markdown: "{{ブロック:今月の収支}}",
        sortOrder: 0,
        enabled: true,
      },
      {
        id: crypto.randomUUID(),
        title: "メモと計算式",
        span: "half",
        markdown:
          "- 現在の総残高: **{{総残高}} 円**\n- 今月の支出: **{{今月の支出}} 円**",
        sortOrder: 1,
        enabled: true,
      },
    ];
    formError = null;
    statusMessage = null;
  };

  const startEdit = (page: CustomPage) => {
    isCreatingNew = false;
    isEditing = true;
    confirmingDeleteId = null;
    titleInput = page.title;
    slugInput = page.slug;
    iconInput = page.icon;
    widgetsDraft = [...page.widgets]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((widget, index) => ({
        ...$state.snapshot(widget),
        sortOrder: index,
      }));
    formError = null;
    statusMessage = null;
  };

  const cancelEdit = () => {
    isEditing = false;
    isCreatingNew = false;
    formError = null;
  };

  const addWidgetDraft = () => {
    widgetsDraft = [...widgetsDraft, createEmptyWidget(widgetsDraft.length)];
  };

  const removeWidgetDraft = (widgetId: string) => {
    widgetsDraft = widgetsDraft
      .filter((widget) => widget.id !== widgetId)
      .map((widget, index) => ({ ...widget, sortOrder: index }));
  };

  const moveWidgetDraft = (index: number, direction: "up" | "down") => {
    const target = direction === "up" ? index - 1 : index + 1;
    if (target < 0 || target >= widgetsDraft.length) {
      return;
    }
    const next = [...widgetsDraft];
    const tmp = next[index];
    const dest = next[target];
    if (!tmp || !dest) {
      return;
    }
    next[index] = dest;
    next[target] = tmp;
    widgetsDraft = next.map((widget, idx) => ({ ...widget, sortOrder: idx }));
  };

  const insertSnippetToWidget = (widgetId: string, snippet: string) => {
    widgetsDraft = widgetsDraft.map((widget) => {
      if (widget.id !== widgetId) {
        return widget;
      }
      const nextMarkdown = widget.markdown
        ? `${widget.markdown}\n${snippet}`
        : snippet;
      return { ...widget, markdown: nextMarkdown };
    });
  };

  const handleSave = async (event: SubmitEvent) => {
    event.preventDefault();
    formError = null;
    statusMessage = null;
    try {
      const saved = await ledgerState.saveCustomPage({
        id: isCreatingNew ? undefined : activePage?.id,
        title: titleInput,
        slug: slugInput,
        icon: iconInput,
        widgets: widgetsDraft.map((widget, index) => ({
          ...$state.snapshot(widget),
          sortOrder: index,
        })),
      });
      isEditing = false;
      isCreatingNew = false;
      statusMessage = `ページ「${saved.title}」を保存しました。`;
      routerState.navigate(`pages/${saved.slug}`, { replace: true });
    } catch (err) {
      formError =
        err instanceof Error ? err.message : "ページの保存に失敗しました。";
    }
  };

  const handleDelete = async (pageId: string) => {
    await ledgerState.deleteCustomPage(pageId);
    confirmingDeleteId = null;
    isEditing = false;
    statusMessage = "カスタムページを削除しました。";
    routerState.navigate(ledgerState.getDefaultHomePagePath(), {
      replace: true,
    });
  };
</script>

<section id="page-custom" class="custom-page">
  <header class="row wrap no-margin custom-page-header">
    <div class="row no-margin max page-title-row">
      {#if activePage && !isCreatingNew}
        <i aria-hidden="true">{activePage.icon}</i>
        <h3 class="no-margin">{activePage.title}</h3>
      {:else}
        <i aria-hidden="true">article</i>
        <h3 class="no-margin">カスタムページ</h3>
      {/if}
    </div>

    <div class="row wrap no-margin header-controls">
      <div
        class="row no-margin month-switcher"
        role="group"
        aria-label="対象月の切替"
      >
        <button
          type="button"
          class="circle transparent small"
          aria-label="前の月へ"
          onclick={() => ledgerState.shiftSelectedMonth(-1)}
        >
          <i aria-hidden="true">chevron_left</i>
        </button>
        <span class="bold month-label">{ledgerState.selectedYearMonth}</span>
        <button
          type="button"
          class="circle transparent small"
          aria-label="次の月へ"
          onclick={() => ledgerState.shiftSelectedMonth(1)}
        >
          <i aria-hidden="true">chevron_right</i>
        </button>
      </div>

      {#if activePage && !isEditing}
        <button
          type="button"
          class="border small"
          onclick={() => startEdit(activePage)}
        >
          <i aria-hidden="true">edit</i>
          <span>ページ編集</span>
        </button>
      {/if}

      <button type="button" class="primary small" onclick={startCreate}>
        <i aria-hidden="true">note_add</i>
        <span>新規ページ</span>
      </button>
    </div>
  </header>

  {#if ledgerState.sortedCustomPages.length > 1}
    <nav class="row wrap no-margin page-tabs" aria-label="カスタムページ一覧">
      {#each ledgerState.sortedCustomPages as page (page.id)}
        <button
          type="button"
          class="chip"
          class:fill={!isCreatingNew && activePage?.id === page.id}
          onclick={() => {
            isEditing = false;
            isCreatingNew = false;
            confirmingDeleteId = null;
            routerState.navigate(`pages/${page.slug}`);
          }}
        >
          <i aria-hidden="true">{page.icon}</i>
          <span>{page.title}</span>
        </button>
      {/each}
    </nav>
  {/if}

  {#if statusMessage}
    <article class="secondary-container no-margin">
      <div class="row">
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

  {#if isEditing}
    <CustomPageEditor
      {isCreatingNew}
      {activePage}
      {confirmingDeleteId}
      {formError}
      bind:titleInput
      bind:slugInput
      bind:iconInput
      {widgetsDraft}
      blockSnippets={BLOCK_SNIPPETS}
      formulaSnippets={FORMULA_SNIPPETS}
      {accountFormulaSnippets}
      {renderWidgetHtml}
      onSave={(e) => void handleSave(e)}
      onCancel={cancelEdit}
      onRequestDelete={(id) => (confirmingDeleteId = id)}
      onCancelDelete={() => (confirmingDeleteId = null)}
      onConfirmDelete={(id) => void handleDelete(id)}
      onAddWidget={addWidgetDraft}
      onMoveWidget={moveWidgetDraft}
      onRemoveWidget={removeWidgetDraft}
      onInsertSnippet={insertSnippetToWidget}
    />
  {:else if activePage}
    {#if activeVisibleWidgets.length === 0}
      <article class="no-margin center-align border">
        <p class="no-margin">
          表示中のウィジェットがありません。「ページ編集」から Markdown
          ウィジェットを追加できます。
        </p>
      </article>
    {:else}
      <div class="grid widget-grid">
        {#each activeVisibleWidgets as widget (widget.id)}
          <div class={getSpanClass(widget.span)}>
            <article class="no-margin border widget-card">
              {#if widget.title}
                <h4 class="small no-margin widget-card-title">
                  {widget.title}
                </h4>
                <hr class="small" />
              {/if}
              <!-- renderSafeMarkdown は生 HTML エスケープ・危険 URL 遮断済み HTML のみ返す -->
              <div class="markdown-body">
                {@html renderWidgetHtml(widget.markdown)}
              </div>
            </article>
          </div>
        {/each}
      </div>
    {/if}
  {:else}
    <article class="no-margin center-align">
      <p>カスタムページがまだありません。「新規ページ」から追加できます。</p>
    </article>
  {/if}
</section>

<style>
  .custom-page {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .custom-page-header {
    align-items: center;
    gap: 0.75rem;
    min-block-size: auto;
    padding: 0;
  }

  .page-title-row {
    flex: 1 1 10rem;
    align-items: center;
    gap: 0.5rem;
    min-inline-size: 0;
  }

  .header-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    max-inline-size: 100%;
  }

  .month-switcher {
    align-items: center;
    gap: 0.25rem;
    padding: 0.1rem 0.4rem;
    background-color: var(--surface-container-low);
    border-radius: 999px;
  }

  .month-label {
    min-inline-size: 4.8rem;
    font-variant-numeric: tabular-nums;
    text-align: center;
  }

  .page-tabs {
    gap: 0.45rem;
  }

  .editor-grid {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .editor-panel {
    display: flex;
    flex-direction: column;
    gap: 0.85rem;
    min-inline-size: 0;
    padding: 1rem;
  }

  .widget-draft-list {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .widget-draft-card {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-inline-size: 0;
    padding: 1rem;
  }

  .widget-draft-actions {
    justify-content: flex-end;
    align-items: center;
    gap: 0.35rem;
    min-block-size: 3rem;
  }

  .widget-inline-preview {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.75rem;
    background-color: var(--surface);
    border: 1px solid var(--outline-variant);
    border-radius: 0.75rem;
  }

  .widget-grid {
    align-items: stretch;
  }

  .widget-card {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    min-inline-size: 0;
    block-size: 100%;
    padding: 1rem;
  }

  .widget-card-title {
    overflow-wrap: anywhere;
  }

  .snippet-row {
    align-items: center;
    gap: 0.35rem;
  }

  .markdown-body {
    min-inline-size: 0;
    line-height: 1.65;
    overflow-wrap: anywhere;
  }

  .markdown-body :global(h1),
  .markdown-body :global(h2),
  .markdown-body :global(h3) {
    margin-block: 0.4rem;
  }

  .markdown-body :global(ul),
  .markdown-body :global(ol) {
    margin-block: 0.25rem;
    padding-inline-start: 1.5rem;
  }

  .markdown-body :global(p) {
    margin-block: 0.35rem;
  }

  .markdown-body :global(pre) {
    padding: 0.75rem;
    overflow-x: auto;
    background-color: var(--surface-container-highest);
    border-radius: 0.5rem;
  }

  .markdown-body :global(blockquote) {
    margin: 0.5rem 0;
    padding-inline-start: 0.75rem;
    border-inline-start: 3px solid var(--primary);
    opacity: 0.9;
  }

  .markdown-body :global(.mk-formula-value) {
    font-weight: 700;
    color: var(--primary);
  }

  .markdown-body :global(.mk-formula-error),
  .markdown-body :global(.mk-blocked-link),
  .markdown-body :global(.mk-block-error) {
    font-size: 0.85em;
    color: var(--error);
  }

  /* 組み込みデータブロック共通スタイル */
  .markdown-body :global(.mk-block) {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
  }

  .markdown-body :global(.mk-block-caption) {
    font-size: 0.82rem;
    opacity: 0.75;
  }

  .markdown-body :global(.mk-block-empty) {
    padding: 0.4rem 0;
    font-size: 0.9rem;
    opacity: 0.75;
  }

  .markdown-body :global(.mk-muted) {
    font-size: 0.8rem;
    opacity: 0.72;
  }

  .markdown-body :global(.mk-val-income) {
    color: var(--primary);
  }

  .markdown-body :global(.mk-val-expense) {
    color: var(--error);
  }

  .markdown-body :global(.mk-val-transfer) {
    color: var(--tertiary);
  }

  .markdown-body :global(.mk-summary-grid) {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr));
    gap: 0.6rem;
  }

  .markdown-body :global(.mk-summary-card) {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    padding: 0.7rem 0.85rem;
    background-color: var(--surface-container-low);
    border-radius: 0.75rem;
  }

  .markdown-body :global(.mk-summary-label) {
    font-size: 0.78rem;
    opacity: 0.78;
  }

  .markdown-body :global(.mk-summary-value) {
    font-size: 1.15rem;
    font-variant-numeric: tabular-nums;
  }

  .markdown-body :global(.mk-color-dot) {
    display: inline-block;
    inline-size: 0.65rem;
    block-size: 0.65rem;
    margin-inline-end: 0.4rem;
    vertical-align: middle;
    border-radius: 50%;
  }

  .markdown-body :global(.mk-cat-row),
  .markdown-body :global(.mk-budget-row) {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .markdown-body :global(.mk-cat-head) {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.25rem 0.75rem;
    font-size: 0.9rem;
  }

  .markdown-body :global(.mk-cat-amount) {
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .markdown-body :global(.mk-bar-track) {
    inline-size: 100%;
    block-size: 0.45rem;
    overflow: hidden;
    background-color: var(--surface-container-highest);
    border-radius: 999px;
  }

  .markdown-body :global(.mk-bar-fill) {
    block-size: 100%;
    background-color: var(--primary);
    border-radius: 999px;
  }

  .markdown-body :global(.mk-bar-fill.is-over) {
    background-color: var(--error);
  }

  .markdown-body :global(.mk-list-row) {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
    padding: 0.35rem 0;
    font-size: 0.92rem;
    border-bottom: 1px solid var(--outline-variant);
  }

  .markdown-body :global(.mk-list-row:last-child) {
    border-bottom: none;
  }

  .markdown-body :global(.mk-list-total) {
    font-weight: 700;
  }

  .markdown-body :global(.mk-list-amount) {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .markdown-body :global(.mk-tx-row) {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
    padding: 0.4rem 0;
    border-bottom: 1px solid var(--outline-variant);
  }

  .markdown-body :global(.mk-tx-row:last-child) {
    border-bottom: none;
  }

  .markdown-body :global(.mk-tx-meta) {
    flex: 1;
    min-inline-size: 0;
  }

  .markdown-body :global(.mk-tx-title) {
    font-size: 0.92rem;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .markdown-body :global(.mk-tx-sub) {
    overflow-wrap: anywhere;
  }

  .markdown-body :global(.mk-tx-amount) {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .markdown-body :global(.mk-cal-grid) {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 0.25rem;
  }

  .markdown-body :global(.mk-cal-head) {
    padding-block: 0.2rem;
    font-size: 0.75rem;
    font-weight: 600;
    text-align: center;
    opacity: 0.75;
  }

  .markdown-body :global(.mk-cal-cell) {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 0.1rem;
    min-block-size: 3.1rem;
    padding: 0.2rem;
    overflow: hidden;
    font-size: 0.7rem;
    background-color: var(--surface-container-low);
    border-radius: 0.4rem;
  }

  .markdown-body :global(.mk-cal-cell.is-empty) {
    background-color: transparent;
  }

  .markdown-body :global(.mk-cal-day) {
    align-self: flex-start;
    font-weight: 600;
    opacity: 0.85;
  }

  .markdown-body :global(.mk-cal-in) {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: var(--primary);
  }

  .markdown-body :global(.mk-cal-out) {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: var(--error);
  }
</style>
