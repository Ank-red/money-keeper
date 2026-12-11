<script lang="ts">
  import { normalizeFormulaIdentifierKey } from "../core/balance";
  import { type MarkdownBlockData, renderSafeMarkdown } from "../core/markdown";
  import type {
    CustomPage,
    MarkdownWidget,
    MarkdownWidgetSpan,
  } from "../core/types";
  import { ledgerState } from "../states/ledgerState.svelte";
  import { routerState } from "../states/routerState.svelte";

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
    return pages[0];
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
    next[index] = next[target];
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
    <form class="editor-grid" onsubmit={(e) => void handleSave(e)} novalidate>
      {#if formError}
        <article class="error-container no-margin" role="alert">
          <p class="no-margin">{formError}</p>
        </article>
      {/if}

      <article class="no-margin border editor-panel">
        <div class="row wrap no-margin">
          <h5 class="max no-margin">
            {isCreatingNew
              ? "新規カスタムページ作成"
              : "ページ設定とウィジェット編集"}
          </h5>
          {#if !isCreatingNew && activePage}
            <button
              type="button"
              class="transparent small error-text"
              onclick={() => (confirmingDeleteId = activePage.id)}
            >
              <i aria-hidden="true">delete</i>
              <span>このページを削除</span>
            </button>
          {/if}
        </div>

        {#if !isCreatingNew && activePage && confirmingDeleteId === activePage.id}
          <article class="error-container no-margin">
            <div class="row wrap">
              <span class="max bold"
                >「{activePage.title}」を削除しますか？</span
              >
              <button
                type="button"
                class="transparent link"
                onclick={() => (confirmingDeleteId = null)}
              >
                キャンセル
              </button>
              <button
                type="button"
                class="error"
                onclick={() => void handleDelete(activePage.id)}
              >
                削除を確定
              </button>
            </div>
          </article>
        {/if}

        <div class="grid">
          <div class="s12 m5">
            <div class="field label border no-margin">
              <input
                type="text"
                id="custom-page-title"
                bind:value={titleInput}
                placeholder=" "
              />
              <label
                for="custom-page-title"
                class:active={titleInput.length > 0}
              >
                ページタイトル
              </label>
            </div>
          </div>
          <div class="s12 m4">
            <div class="field label border no-margin">
              <input
                type="text"
                id="custom-page-slug"
                bind:value={slugInput}
                placeholder=" "
              />
              <label for="custom-page-slug" class:active={slugInput.length > 0}>
                URL スラッグ
              </label>
            </div>
          </div>
          <div class="s12 m3">
            <div class="field label border no-margin">
              <input
                type="text"
                id="custom-page-icon"
                bind:value={iconInput}
                placeholder=" "
              />
              <label for="custom-page-icon" class:active={iconInput.length > 0}>
                アイコン名
              </label>
            </div>
          </div>
        </div>

        <hr class="small" />

        <div class="row wrap no-margin">
          <h6 class="max no-margin">
            Markdown ウィジェット（{widgetsDraft.length} 件）
          </h6>
          <button type="button" class="border small" onclick={addWidgetDraft}>
            <i aria-hidden="true">add</i>
            <span>ウィジェットを追加</span>
          </button>
        </div>

        {#if widgetsDraft.length === 0}
          <p class="small-text no-margin">
            ウィジェットがありません。「ウィジェットを追加」からカードを作成してください。
          </p>
        {:else}
          <div class="widget-draft-list">
            {#each widgetsDraft as widget, index (widget.id)}
              <article class="no-margin fill widget-draft-card">
                <div class="grid">
                  <div class="s12 m5">
                    <div class="field label border no-margin">
                      <input
                        type="text"
                        id={`widget-title-${widget.id}`}
                        bind:value={widget.title}
                        placeholder=" "
                      />
                      <label
                        for={`widget-title-${widget.id}`}
                        class:active={widget.title.length > 0}
                      >
                        カード見出し（空欄で非表示）
                      </label>
                    </div>
                  </div>
                  <div class="s12 m3">
                    <div class="field label suffix border no-margin">
                      <select
                        id={`widget-span-${widget.id}`}
                        bind:value={widget.span}
                      >
                        <option value="third">1/3 幅</option>
                        <option value="half">1/2 幅</option>
                        <option value="full">全幅</option>
                      </select>
                      <label for={`widget-span-${widget.id}`} class="active">
                        カード幅
                      </label>
                      <i aria-hidden="true">arrow_drop_down</i>
                    </div>
                  </div>
                  <div class="s12 m4">
                    <div class="row wrap no-margin widget-draft-actions">
                      <label class="checkbox">
                        <input type="checkbox" bind:checked={widget.enabled} />
                        <span>表示</span>
                      </label>
                      <button
                        type="button"
                        class="circle transparent small"
                        aria-label="上へ移動"
                        disabled={index === 0}
                        onclick={() => moveWidgetDraft(index, "up")}
                      >
                        <i aria-hidden="true">arrow_upward</i>
                      </button>
                      <button
                        type="button"
                        class="circle transparent small"
                        aria-label="下へ移動"
                        disabled={index === widgetsDraft.length - 1}
                        onclick={() => moveWidgetDraft(index, "down")}
                      >
                        <i aria-hidden="true">arrow_downward</i>
                      </button>
                      <button
                        type="button"
                        class="circle transparent small error-text"
                        aria-label="ウィジェットを削除"
                        onclick={() => removeWidgetDraft(widget.id)}
                      >
                        <i aria-hidden="true">delete</i>
                      </button>
                    </div>
                  </div>
                </div>

                <div class="row wrap snippet-row">
                  <span class="small-text">データブロック:</span>
                  {#each BLOCK_SNIPPETS as block (block.snippet)}
                    <button
                      type="button"
                      class="chip small"
                      onclick={() =>
                        insertSnippetToWidget(widget.id, block.snippet)}
                    >
                      {block.label}
                    </button>
                  {/each}
                </div>

                <div class="row wrap snippet-row">
                  <span class="small-text">集計数式:</span>
                  {#each FORMULA_SNIPPETS as snippet (snippet)}
                    <button
                      type="button"
                      class="chip small"
                      onclick={() => insertSnippetToWidget(widget.id, snippet)}
                    >
                      {snippet}
                    </button>
                  {/each}
                </div>

                {#if accountFormulaSnippets.length > 0}
                  <div class="row wrap snippet-row">
                    <span class="small-text">口座残高変数:</span>
                    {#each accountFormulaSnippets as item (item.accountId)}
                      <button
                        type="button"
                        class="chip small"
                        title={`${item.label} の現在残高を挿入`}
                        onclick={() =>
                          insertSnippetToWidget(widget.id, item.snippet)}
                      >
                        {item.snippet}
                      </button>
                    {/each}
                  </div>
                {/if}

                <div class="field textarea label border no-margin">
                  <textarea
                    id={`widget-md-${widget.id}`}
                    rows="5"
                    bind:value={widget.markdown}
                    placeholder=" "></textarea>
                  <label
                    for={`widget-md-${widget.id}`}
                    class:active={widget.markdown.length > 0}
                  >
                    Markdown 本文（生 HTML は安全のため自動無効化されます）
                  </label>
                </div>

                <div class="widget-inline-preview">
                  <div class="small-text bold">プレビュー</div>
                  <!-- renderSafeMarkdown は生 HTML エスケープ・危険 URL 遮断済み HTML のみ返す -->
                  <div class="markdown-body">
                    {@html renderWidgetHtml(widget.markdown)}
                  </div>
                </div>
              </article>
            {/each}
          </div>
        {/if}

        <nav class="right-align">
          <button type="button" class="transparent link" onclick={cancelEdit}>
            キャンセル
          </button>
          <button type="submit" class="primary">
            <i aria-hidden="true">save</i>
            <span>保存する</span>
          </button>
        </nav>
      </article>
    </form>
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
                <h6 class="no-margin widget-card-title">{widget.title}</h6>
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

<style lang="scss">
  .custom-page {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .custom-page-header {
    padding: 0;
    min-block-size: auto;
    gap: 0.75rem;
    align-items: center;
  }

  .page-title-row {
    gap: 0.5rem;
    align-items: center;
    flex: 1 1 10rem;
    min-inline-size: 0;
  }

  .header-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
    max-inline-size: 100%;
  }

  .month-switcher {
    gap: 0.25rem;
    align-items: center;
    padding: 0.1rem 0.4rem;
    border-radius: 999px;
    background-color: var(--surface-container-low);
  }

  .month-label {
    font-variant-numeric: tabular-nums;
    min-inline-size: 4.8rem;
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
    gap: 0.35rem;
    align-items: center;
    justify-content: flex-end;
    min-block-size: 3rem;
  }

  .widget-inline-preview {
    padding: 0.75rem;
    border-radius: 0.75rem;
    background-color: var(--surface);
    border: 1px solid var(--outline-variant);
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .widget-grid {
    align-items: stretch;
  }

  .widget-card {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    block-size: 100%;
    min-inline-size: 0;
    padding: 1rem;
  }

  .widget-card-title {
    overflow-wrap: anywhere;
  }

  .snippet-row {
    gap: 0.35rem;
    align-items: center;
  }

  .markdown-body {
    overflow-wrap: anywhere;
    line-height: 1.65;
    min-inline-size: 0;
  }

  .markdown-body :global(h1),
  .markdown-body :global(h2),
  .markdown-body :global(h3) {
    margin-block: 0.4rem;
  }

  .markdown-body :global(ul),
  .markdown-body :global(ol) {
    padding-inline-start: 1.5rem;
    margin-block: 0.25rem;
  }

  .markdown-body :global(p) {
    margin-block: 0.35rem;
  }

  .markdown-body :global(pre) {
    padding: 0.75rem;
    border-radius: 0.5rem;
    background-color: var(--surface-container-highest);
    overflow-x: auto;
  }

  .markdown-body :global(blockquote) {
    margin: 0.5rem 0;
    padding-inline-start: 0.75rem;
    border-inline-start: 3px solid var(--primary);
    opacity: 0.9;
  }

  .markdown-body :global(.mk-formula-value) {
    color: var(--primary);
    font-weight: 700;
  }

  .markdown-body :global(.mk-formula-error),
  .markdown-body :global(.mk-blocked-link),
  .markdown-body :global(.mk-block-error) {
    color: var(--error);
    font-size: 0.85em;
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
    font-size: 0.9rem;
    opacity: 0.75;
    padding: 0.4rem 0;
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
    border-radius: 0.75rem;
    background-color: var(--surface-container-low);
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
    border-radius: 50%;
    margin-inline-end: 0.4rem;
    vertical-align: middle;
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
    font-variant-numeric: tabular-nums;
    font-weight: 600;
  }

  .markdown-body :global(.mk-bar-track) {
    inline-size: 100%;
    block-size: 0.45rem;
    border-radius: 999px;
    background-color: var(--surface-container-highest);
    overflow: hidden;
  }

  .markdown-body :global(.mk-bar-fill) {
    block-size: 100%;
    border-radius: 999px;
    background-color: var(--primary);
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
    border-bottom: 1px solid var(--outline-variant);
    font-size: 0.92rem;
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
    min-inline-size: 0;
    flex: 1;
  }

  .markdown-body :global(.mk-tx-title) {
    font-weight: 600;
    font-size: 0.92rem;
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
    text-align: center;
    font-size: 0.75rem;
    font-weight: 600;
    opacity: 0.75;
    padding-block: 0.2rem;
  }

  .markdown-body :global(.mk-cal-cell) {
    min-block-size: 3.1rem;
    padding: 0.2rem;
    border-radius: 0.4rem;
    background-color: var(--surface-container-low);
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 0.1rem;
    font-size: 0.7rem;
    overflow: hidden;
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
    color: var(--primary);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .markdown-body :global(.mk-cal-out) {
    color: var(--error);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
</style>
