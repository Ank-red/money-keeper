<script lang="ts">
  /** カスタムページのメタ情報・Markdown ウィジェット編集フォーム */
  import type { CustomPage, MarkdownWidget } from "../core/types.ts";

  interface Props {
    isCreatingNew: boolean;
    activePage: CustomPage | null;
    confirmingDeleteId: string | null;
    formError: string | null;
    titleInput: string;
    slugInput: string;
    iconInput: string;
    widgetsDraft: MarkdownWidget[];
    blockSnippets: readonly { label: string; snippet: string }[];
    formulaSnippets: readonly string[];
    accountFormulaSnippets: readonly {
      accountId: string;
      label: string;
      snippet: string;
    }[];
    renderWidgetHtml: (md: string) => string;
    onSave: (event: SubmitEvent) => void;
    onCancel: () => void;
    onRequestDelete: (id: string) => void;
    onCancelDelete: () => void;
    onConfirmDelete: (id: string) => void;
    onAddWidget: () => void;
    onMoveWidget: (index: number, direction: "up" | "down") => void;
    onRemoveWidget: (widgetId: string) => void;
    onInsertSnippet: (widgetId: string, snippet: string) => void;
  }

  let {
    isCreatingNew,
    activePage,
    confirmingDeleteId,
    formError,
    titleInput = $bindable(),
    slugInput = $bindable(),
    iconInput = $bindable(),
    widgetsDraft,
    blockSnippets,
    formulaSnippets,
    accountFormulaSnippets,
    renderWidgetHtml,
    onSave,
    onCancel,
    onRequestDelete,
    onCancelDelete,
    onConfirmDelete,
    onAddWidget,
    onMoveWidget,
    onRemoveWidget,
    onInsertSnippet,
  }: Props = $props();
</script>

<form class="editor-grid" onsubmit={onSave} novalidate>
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
          onclick={() => onRequestDelete(activePage.id)}
        >
          <i aria-hidden="true">delete</i>
          <span>このページを削除</span>
        </button>
      {/if}
    </div>

    {#if !isCreatingNew && activePage && confirmingDeleteId === activePage.id}
      <article class="error-container no-margin">
        <div class="row wrap">
          <span class="max bold">「{activePage.title}」を削除しますか？</span>
          <button
            type="button"
            class="transparent link"
            onclick={onCancelDelete}
          >
            キャンセル
          </button>
          <button
            type="button"
            class="error"
            onclick={() => onConfirmDelete(activePage.id)}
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
          <label for="custom-page-title" class:active={titleInput.length > 0}>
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
      <button type="button" class="border small" onclick={onAddWidget}>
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
                    onclick={() => onMoveWidget(index, "up")}
                  >
                    <i aria-hidden="true">arrow_upward</i>
                  </button>
                  <button
                    type="button"
                    class="circle transparent small"
                    aria-label="下へ移動"
                    disabled={index === widgetsDraft.length - 1}
                    onclick={() => onMoveWidget(index, "down")}
                  >
                    <i aria-hidden="true">arrow_downward</i>
                  </button>
                  <button
                    type="button"
                    class="circle transparent small error-text"
                    aria-label="ウィジェットを削除"
                    onclick={() => onRemoveWidget(widget.id)}
                  >
                    <i aria-hidden="true">delete</i>
                  </button>
                </div>
              </div>
            </div>

            <div class="row wrap snippet-row">
              <span class="small-text">データブロック:</span>
              {#each blockSnippets as block (block.snippet)}
                <button
                  type="button"
                  class="chip small"
                  onclick={() => onInsertSnippet(widget.id, block.snippet)}
                >
                  {block.label}
                </button>
              {/each}
            </div>

            <div class="row wrap snippet-row">
              <span class="small-text">集計数式:</span>
              {#each formulaSnippets as snippet (snippet)}
                <button
                  type="button"
                  class="chip small"
                  onclick={() => onInsertSnippet(widget.id, snippet)}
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
                    onclick={() => onInsertSnippet(widget.id, item.snippet)}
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
      <button type="button" class="transparent link" onclick={onCancel}>
        キャンセル
      </button>
      <button type="submit" class="primary">
        <i aria-hidden="true">save</i>
        <span>保存する</span>
      </button>
    </nav>
  </article>
</form>

<style>
  .editor-grid {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .editor-panel {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .widget-draft-list {
    display: flex;
    flex-direction: column;
    gap: 0.85rem;
  }

  .widget-draft-card {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
  }

  .widget-draft-actions {
    gap: 0.25rem;
    justify-content: flex-end;
    align-items: center;
    block-size: 100%;
  }

  .snippet-row {
    gap: 0.35rem;
    align-items: center;
  }

  .widget-inline-preview {
    padding: 0.75rem;
    border: 1px dashed var(--outline-variant);
    border-radius: 0.75rem;
    background: var(--surface);
  }
</style>
