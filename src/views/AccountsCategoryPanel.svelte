<script lang="ts">
  /** 口座カテゴリ（残高表示・総資産算入・使える残高算入）の管理パネル */
  import type { AccountCategory } from "../core/types.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";

  interface Props {
    iconOptions: readonly { value: string; label: string }[];
    isSaving: boolean;
    onFeedback: (msg: string | null) => void;
    onClose: () => void;
  }

  let {
    iconOptions,
    isSaving = $bindable(),
    onFeedback,
    onClose,
  }: Props = $props();

  let editingAccCategoryId = $state<string | null>(null);
  let accCatNameInput = $state("");
  let accCatIconInput = $state("account_balance_wallet");
  let accCatShowBalance = $state(true);
  let accCatIncludeTotal = $state(true);
  let accCatIncludeSpendable = $state(true);
  let accCatError = $state<string | null>(null);

  const resetAccCategoryForm = () => {
    editingAccCategoryId = null;
    accCatNameInput = "";
    accCatIconInput = "account_balance_wallet";
    accCatShowBalance = true;
    accCatIncludeTotal = true;
    accCatIncludeSpendable = true;
    accCatError = null;
  };

  const startEditAccCategory = (cat: AccountCategory) => {
    editingAccCategoryId = cat.id;
    accCatNameInput = cat.name;
    accCatIconInput = cat.icon;
    accCatShowBalance = cat.showBalance;
    accCatIncludeTotal = cat.includeInTotalAssets;
    accCatIncludeSpendable = cat.includeInSpendable;
    accCatError = null;
  };

  const handleSaveAccCategory = async (event: SubmitEvent) => {
    event.preventDefault();
    if (isSaving) {
      return;
    }
    accCatError = null;
    onFeedback(null);
    isSaving = true;
    try {
      const saved = await ledgerState.saveAccountCategory({
        id: editingAccCategoryId ?? undefined,
        name: accCatNameInput,
        icon: accCatIconInput,
        showBalance: accCatShowBalance,
        includeInTotalAssets: accCatShowBalance ? accCatIncludeTotal : false,
        includeInSpendable: accCatShowBalance ? accCatIncludeSpendable : false,
      });
      onFeedback(
        editingAccCategoryId
          ? `口座カテゴリ「${saved.name}」を更新しました。`
          : `口座カテゴリ「${saved.name}」を追加しました。`,
      );
      resetAccCategoryForm();
    } catch (err) {
      accCatError =
        err instanceof Error
          ? err.message
          : "口座カテゴリの保存に失敗しました。";
    } finally {
      isSaving = false;
    }
  };

  const handleDeleteAccCategory = async (cat: AccountCategory) => {
    onFeedback(null);
    const res = await ledgerState.deleteAccountCategory(cat.id);
    if (!res.deleted) {
      onFeedback(res.reason ?? "口座カテゴリを削除できませんでした。");
      return;
    }
    if (editingAccCategoryId === cat.id) {
      resetAccCategoryForm();
    }
    onFeedback(`口座カテゴリ「${cat.name}」を削除しました。`);
  };
</script>

<article class="no-margin border account-category-panel">
  <div class="row wrap no-margin">
    <h5 class="max no-margin">口座カテゴリ管理</h5>
    <button
      type="button"
      class="circle transparent small"
      aria-label="口座カテゴリ管理を閉じる"
      onclick={onClose}
    >
      <i aria-hidden="true">close</i>
    </button>
  </div>
  <p class="small-text no-margin">
    残高表示の有無や「使える残高」「総資産」への集計対象を口座カテゴリごとに宣言的に制御できます。
  </p>

  <div class="border acc-cat-list" role="list">
    {#each ledgerState.sortedAccountCategories as cat (cat.id)}
      <div class="acc-cat-row" role="listitem">
        <div class="acc-cat-info">
          <div class="row no-margin acc-cat-title">
            <i class="small" aria-hidden="true">{cat.icon}</i>
            <span class="bold">{cat.name}</span>
          </div>
          <div class="acc-cat-chips">
            <span class="chip tiny">
              {cat.showBalance ? "残高表示: オン" : "残高非表示（通過枠）"}
            </span>
            {#if cat.showBalance}
              <span class="chip tiny">
                {cat.includeInTotalAssets ? "総資産に含む" : "総資産から除外"}
              </span>
              <span class="chip tiny">
                {cat.includeInSpendable
                  ? "使える残高に含む"
                  : "ロック貯蓄（使える残高除外）"}
              </span>
            {/if}
          </div>
        </div>
        <div class="acc-cat-actions">
          <button
            type="button"
            class="transparent small"
            onclick={() => startEditAccCategory(cat)}
          >
            <i aria-hidden="true">edit</i>
            <span>編集</span>
          </button>
          <button
            type="button"
            class="transparent small error-text"
            onclick={() => void handleDeleteAccCategory(cat)}
          >
            <i aria-hidden="true">delete</i>
            <span>削除</span>
          </button>
        </div>
      </div>
    {/each}
  </div>

  <form
    class="acc-cat-form"
    onsubmit={(e) => void handleSaveAccCategory(e)}
    novalidate
  >
    <div class="bold small-text">
      {editingAccCategoryId ? "口座カテゴリを編集" : "新しい口座カテゴリを追加"}
    </div>
    {#if accCatError}
      <p class="error-text small-text no-margin" role="alert">
        {accCatError}
      </p>
    {/if}

    <div class="grid no-margin">
      <div class="s12 m6">
        <div class="field label border no-margin">
          <input
            type="text"
            id="acc-cat-name-input"
            bind:value={accCatNameInput}
            placeholder=" "
            required
          />
          <label
            for="acc-cat-name-input"
            class:active={accCatNameInput.length > 0}
          >
            口座カテゴリ名（例: 目的別ロック貯蓄）
          </label>
        </div>
      </div>
      <div class="s12 m6">
        <div class="field label suffix border no-margin">
          <select id="acc-cat-icon-select" bind:value={accCatIconInput}>
            {#each iconOptions as opt (opt.value)}
              <option value={opt.value}>{opt.label}</option>
            {/each}
          </select>
          <label for="acc-cat-icon-select" class="active">アイコン</label>
          <i aria-hidden="true">arrow_drop_down</i>
        </div>
      </div>
    </div>

    <div class="acc-cat-flags">
      <label class="switch">
        <input type="checkbox" bind:checked={accCatShowBalance} />
        <span>残高を表示する（オフにするとデビット・通販等の通過枠）</span>
      </label>
      {#if accCatShowBalance}
        <label class="switch">
          <input type="checkbox" bind:checked={accCatIncludeTotal} />
          <span>総資産に含める</span>
        </label>
        <label class="switch">
          <input type="checkbox" bind:checked={accCatIncludeSpendable} />
          <span>「使える残高」に含める（オフでロック貯蓄）</span>
        </label>
      {/if}
    </div>

    <nav class="right-align no-margin">
      {#if editingAccCategoryId}
        <button
          type="button"
          class="transparent link"
          onclick={resetAccCategoryForm}
        >
          キャンセル
        </button>
      {/if}
      <button type="submit" class="primary small" disabled={isSaving}>
        <i aria-hidden="true">save</i>
        <span>{editingAccCategoryId ? "カテゴリを更新" : "カテゴリを追加"}</span
        >
      </button>
    </nav>
  </form>
</article>

<style>
  .account-category-panel {
    display: flex;
    flex-direction: column;
    gap: 0.85rem;
  }

  .acc-cat-list {
    border-radius: 0.75rem;
    background-color: var(--surface);
  }

  .acc-cat-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 0.75rem;
    padding: 0.75rem 0.875rem;
    border-bottom: 1px solid var(--outline-variant);
  }

  .acc-cat-row:last-child {
    border-bottom: none;
  }

  .acc-cat-info {
    flex: 1 1 14rem;
    min-inline-size: 0;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .acc-cat-title {
    gap: 0.4rem;
    align-items: center;
  }

  .acc-cat-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
  }

  .acc-cat-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem;
  }

  .acc-cat-form {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding-block-start: 0.5rem;
    border-block-start: 1px solid var(--outline-variant);
  }

  .acc-cat-flags {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
  }

  .acc-cat-flags :global(label.switch) {
    white-space: normal;
    align-items: flex-start;
    max-inline-size: 100%;
    line-height: 1.4;
  }

  .acc-cat-flags :global(label.switch > span) {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .chip.tiny {
    block-size: 1.25rem;
    padding: 0 0.45rem;
    font-size: 0.72rem;
  }
</style>
