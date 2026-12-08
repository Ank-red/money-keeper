<script lang="ts">
  import { renderSafeMarkdown } from "../core/markdown";
  import type { CustomPage } from "../core/types";
  import { ledgerState } from "../states/ledgerState.svelte";
  import { routerState } from "../states/routerState.svelte";

  const FORMULA_SNIPPETS: readonly string[] = [
    "{{総残高}}",
    "{{今月の収入}}",
    "{{今月の支出}}",
    "{{今月の収支}}",
    "{{ROUND(今月の収入 * 0.2 - 食費)}}",
  ];

  let isEditing = $state(false);
  let isCreatingNew = $state(false);
  let confirmingDeleteId = $state<string | null>(null);

  let titleInput = $state("");
  let slugInput = $state("");
  let iconInput = $state("article");
  let markdownInput = $state("");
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

  const previewHtml = $derived(
    renderSafeMarkdown(
      isEditing ? markdownInput : (activePage?.markdown ?? ""),
      {
        formulaVariables: ledgerState.formulaVariables,
        basePath: import.meta.env.BASE_URL,
      },
    ),
  );

  const startCreate = () => {
    isCreatingNew = true;
    isEditing = true;
    confirmingDeleteId = null;
    titleInput = "新しいカスタムページ";
    slugInput = `page-${ledgerState.customPages.length + 1}`;
    iconInput = "article";
    markdownInput = [
      "# カスタムページ",
      "",
      "- 現在の総残高: **{{総残高}} 円**",
      "- 今月の支出: **{{今月の支出}} 円**",
    ].join("\n");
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
    markdownInput = page.markdown;
    formError = null;
    statusMessage = null;
  };

  const cancelEdit = () => {
    isEditing = false;
    isCreatingNew = false;
    formError = null;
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
        markdown: markdownInput,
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
    routerState.navigate("pages", { replace: true });
  };

  const insertSnippet = (snippet: string) => {
    markdownInput = markdownInput ? `${markdownInput}\n${snippet}` : snippet;
  };
</script>

<section id="page-custom" class="custom-page">
  <header class="row wrap no-margin custom-page-header">
    <h3 class="max no-margin">カスタムページ</h3>
    <button type="button" class="primary" onclick={startCreate}>
      <i aria-hidden="true">note_add</i>
      <span>新規ページ作成</span>
    </button>
  </header>

  {#if ledgerState.sortedCustomPages.length > 0}
    <nav class="row wrap no-margin page-tabs" aria-label="カスタムページ一覧">
      {#each ledgerState.sortedCustomPages as page (page.id)}
        <button
          type="button"
          class="chip"
          class:fill={!isCreatingNew && activePage?.id === page.id}
          onclick={() => {
            isEditing = false;
            isCreatingNew = false;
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

  {#if isEditing}
    <form class="editor-grid" onsubmit={(e) => void handleSave(e)} novalidate>
      {#if formError}
        <article class="error-container no-margin" role="alert">
          <p class="no-margin">{formError}</p>
        </article>
      {/if}

      <article class="no-margin border editor-panel">
        <div class="grid no-margin">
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

        <div class="row wrap no-margin snippet-row">
          <span class="small-text">集計値の埋め込み:</span>
          {#each FORMULA_SNIPPETS as snippet (snippet)}
            <button
              type="button"
              class="chip small"
              onclick={() => insertSnippet(snippet)}
            >
              {snippet}
            </button>
          {/each}
        </div>

        <div class="field textarea label border no-margin">
          <textarea
            id="custom-page-markdown"
            rows="12"
            bind:value={markdownInput}
            placeholder=" "></textarea>
          <label
            for="custom-page-markdown"
            class:active={markdownInput.length > 0}
          >
            Markdown 本文（生 HTML は安全のため自動無効化されます）
          </label>
        </div>

        <nav class="right-align no-margin">
          <button type="button" class="transparent link" onclick={cancelEdit}>
            キャンセル
          </button>
          <button type="submit" class="primary">
            <i aria-hidden="true">save</i>
            <span>保存する</span>
          </button>
        </nav>
      </article>

      <article class="no-margin fill preview-panel">
        <div class="small-text bold">安全なプレビュー描画</div>
        <hr class="small" />
        <!-- renderSafeMarkdown は生 HTML エスケープおよび危険 URL 遮断済み HTML のみ返す -->
        <div class="markdown-body">
          {@html previewHtml}
        </div>
      </article>
    </form>
  {:else if activePage}
    <article class="no-margin border view-panel">
      <header class="row wrap no-margin view-header">
        <i class="small" aria-hidden="true">{activePage.icon}</i>
        <h5 class="max no-margin">{activePage.title}</h5>
        <button
          type="button"
          class="border small"
          onclick={() => startEdit(activePage)}
        >
          <i aria-hidden="true">edit</i>
          <span>編集</span>
        </button>
        <button
          type="button"
          class="transparent small error-text"
          onclick={() => (confirmingDeleteId = activePage.id)}
        >
          <i aria-hidden="true">delete</i>
          <span>削除</span>
        </button>
      </header>

      {#if confirmingDeleteId === activePage.id}
        <article class="error-container no-margin">
          <div class="row wrap no-margin">
            <span class="max bold">「{activePage.title}」を削除しますか？</span>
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

      <hr class="medium" />
      <!-- renderSafeMarkdown は生 HTML エスケープおよび危険 URL 遮断済み HTML のみ返す -->
      <div class="markdown-body">
        {@html previewHtml}
      </div>
    </article>
  {:else}
    <article class="no-margin center-align">
      <p>
        カスタムページがまだありません。「新規ページ作成」から追加できます。
      </p>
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
  }

  .page-tabs {
    gap: 0.45rem;
  }

  .editor-grid {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .editor-panel,
  .preview-panel,
  .view-panel {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-inline-size: 0;
  }

  .snippet-row {
    gap: 0.35rem;
    align-items: center;
  }

  .markdown-body {
    overflow-wrap: anywhere;
    line-height: 1.65;
  }

  .markdown-body :global(h1),
  .markdown-body :global(h2),
  .markdown-body :global(h3) {
    margin-block: 0.5rem;
  }

  .markdown-body :global(ul),
  .markdown-body :global(ol) {
    padding-inline-start: 1.5rem;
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
  .markdown-body :global(.mk-blocked-link) {
    color: var(--error);
    font-size: 0.85em;
  }
</style>
