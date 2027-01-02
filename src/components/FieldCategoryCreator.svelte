<script lang="ts">
  import { Icon } from "aquarim/svelte";
  import type { Category, CategoryKind } from "../core/types.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";

  interface Props {
    /** 作成するカテゴリの収支区分（支出 / 収入） */
    kind: CategoryKind;
    /** 作成（または同名合流）完了時のコールバック */
    onCreated: (category: Category) => void;
    /** キャンセル時のコールバック（任意） */
    onCancel?: () => void;
    /** コンパクト表示（タイムラインのインライン編集向け） */
    compact?: boolean;
  }

  let { kind, onCreated, onCancel, compact = false }: Props = $props();

  let nameInput = $state("");
  let parentIdInput = $state("");
  let isSaving = $state(false);
  let errorMessage = $state<string | null>(null);

  const parentCandidates = $derived(
    ledgerState.sortedCategories.filter(
      (cat) => !cat.archived && cat.kind === kind && !cat.parentId,
    ),
  );

  const handleSubmit = async () => {
    const trimmed = nameInput.trim();
    if (!trimmed) {
      errorMessage = "カテゴリ名を入力してください。";
      return;
    }
    errorMessage = null;
    isSaving = true;
    try {
      const created = await ledgerState.ensureCategoryByNameSpec(
        trimmed,
        kind,
        {
          parentId: parentIdInput || null,
        },
      );
      nameInput = "";
      parentIdInput = "";
      onCreated(created);
    } catch (err) {
      errorMessage =
        err instanceof Error ? err.message : "カテゴリの追加に失敗しました。";
    } finally {
      isSaving = false;
    }
  };
</script>

<div class="inline-category-creator surface-container-low round" class:compact>
  <div class="creator-header">
    <span class="creator-title">
      <Icon name="add_circle" />
      <span>新規{kind === "income" ? "収入" : "支出"}カテゴリを即時追加</span>
    </span>
    {#if onCancel}
      <button
        type="button"
        class="transparent circle small"
        onclick={onCancel}
        aria-label="カテゴリ追加を閉じる"
      >
        <Icon name="close" />
      </button>
    {/if}
  </div>

  <div class="creator-fields">
    <div class="field border round small creator-field">
      <input
        type="text"
        bind:value={nameInput}
        placeholder="例: 外食 または 食費 / 外食"
        aria-label="新規カテゴリ名"
        onkeydown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void handleSubmit();
          }
        }}
      />
    </div>

    <div class="field border round small creator-field">
      <select bind:value={parentIdInput} aria-label="親カテゴリ（任意）">
        <option value="">親カテゴリなし（大カテゴリ）</option>
        {#each parentCandidates as parent (parent.id)}
          <option value={parent.id}>親: {parent.name}</option>
        {/each}
      </select>
    </div>

    <button
      type="button"
      class="small primary"
      disabled={isSaving || !nameInput.trim()}
      onclick={() => void handleSubmit()}
    >
      <Icon name="check" />
      <span>追加</span>
    </button>
  </div>

  {#if errorMessage}
    <p class="error-text small-text no-margin">{errorMessage}</p>
  {/if}
</div>

<style>
  .inline-category-creator {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.75rem;
    border: 1px solid var(--outline-variant);
  }

  .inline-category-creator.compact {
    padding: 0.625rem;
  }

  .creator-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }

  .creator-title {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    font-size: 0.85rem;
    font-weight: 600;
  }

  .creator-fields {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  .creator-field {
    flex: 1 1 11rem;
    min-inline-size: 0;
    margin-block: 0;
  }

  .creator-field input,
  .creator-field select {
    inline-size: 100%;
  }

  @media (max-width: 600px) {
    .creator-fields {
      flex-direction: column;
      align-items: stretch;
    }

    .creator-field {
      flex: 1 1 auto;
      inline-size: 100%;
    }
  }
</style>
