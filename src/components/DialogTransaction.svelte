<script lang="ts">
  import { tick } from "svelte";
  import type { Category, TransactionType } from "../core/types.ts";
  import { UNLINKED_ACCOUNT_FILTER_VALUE } from "../core/types.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";
  import {
    TRANSACTION_DIALOG_ID,
    transactionModal,
  } from "../states/transactionDialogState.svelte.ts";
  import FieldCategoryCreator from "./FieldCategoryCreator.svelte";

  let showInlineCategoryCreator = $state(false);

  const orderedModalCategories = $derived(
    transactionModal.type === "transfer"
      ? []
      : ledgerState.getOrderedCategoriesByKind(
          transactionModal.type === "income" ? "income" : "expense",
        ),
  );

  const handleInlineCategoryCreated = (category: Category) => {
    transactionModal.categoryId = category.id;
    showInlineCategoryCreator = false;
  };

  const transactionTypes: readonly {
    value: TransactionType;
    label: string;
    icon: string;
  }[] = [
    { value: "expense", label: "支出", icon: "remove_circle" },
    { value: "income", label: "収入", icon: "add_circle" },
    { value: "transfer", label: "振替", icon: "swap_horiz" },
  ];

  let dialogEl = $state<HTMLDialogElement | null>(null);
  let amountInputEl = $state<HTMLInputElement | null>(null);
  let previouslyFocused: HTMLElement | null = null;

  $effect(() => {
    if (transactionModal.isOpen) {
      if (
        typeof document !== "undefined" &&
        document.activeElement instanceof HTMLElement &&
        !dialogEl?.contains(document.activeElement)
      ) {
        previouslyFocused = document.activeElement;
      }
      void tick().then(() => {
        amountInputEl?.focus();
      });
    } else if (previouslyFocused) {
      const toRestore = previouslyFocused;
      previouslyFocused = null;
      if (toRestore.isConnected) {
        toRestore.focus();
      }
    }
  });

  const handleDialogKeydown = (event: KeyboardEvent) => {
    if (!transactionModal.isOpen) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      transactionModal.close();
      return;
    }
    if (event.key !== "Tab" || !dialogEl) {
      return;
    }
    const focusables = Array.from(
      dialogEl.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusables.length === 0) {
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (!first || !last) {
      return;
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleSubmit = (event: SubmitEvent) => {
    event.preventDefault();
    void transactionModal.submit();
  };
</script>

<dialog
  bind:this={dialogEl}
  id={TRANSACTION_DIALOG_ID}
  class="transaction-dialog"
  aria-modal="true"
  aria-labelledby="dialog-transaction-title"
  onkeydown={handleDialogKeydown}
>
  <header class="row no-margin dialog-header">
    <h5 id="dialog-transaction-title" class="max no-margin">
      {transactionModal.isEditing ? "取引を編集" : "新しい取引を追加"}
    </h5>
    <button
      type="button"
      class="circle transparent"
      aria-label="閉じる"
      onclick={() => transactionModal.close()}
    >
      <i aria-hidden="true">close</i>
    </button>
  </header>

  <form class="transaction-form no-margin" onsubmit={handleSubmit} novalidate>
    <nav class="group connected type-selector no-margin" aria-label="取引種別">
      {#each transactionTypes as item (item.value)}
        <button
          type="button"
          class="max"
          class:active={transactionModal.type === item.value}
          aria-pressed={transactionModal.type === item.value}
          onclick={() => transactionModal.setType(item.value)}
        >
          <i aria-hidden="true">{item.icon}</i>
          <span>{item.label}</span>
        </button>
      {/each}
    </nav>

    {#if transactionModal.validationError}
      <p class="error-text validation-message no-margin" role="alert">
        <i aria-hidden="true">error</i>
        <span>{transactionModal.validationError}</span>
      </p>
    {/if}

    <div class="field label border no-margin">
      <input
        type="date"
        id="dialog-transaction-date"
        bind:value={transactionModal.date}
        required
      />
      <label for="dialog-transaction-date" class="active">日付</label>
    </div>

    <div class="field label border no-margin">
      <input
        bind:this={amountInputEl}
        type="number"
        id="dialog-transaction-amount"
        bind:value={transactionModal.amountInput}
        placeholder=" "
        min="1"
        step="1"
        inputmode="numeric"
        required
      />
      <label
        for="dialog-transaction-amount"
        class:active={transactionModal.amountInput.length > 0}
      >
        金額（円）
      </label>
    </div>

    <div class="field label suffix border no-margin">
      <select
        id="dialog-transaction-account"
        bind:value={transactionModal.accountId}
        required
      >
        <option value={UNLINKED_ACCOUNT_FILTER_VALUE}>
          口座なし（紐付けない）
        </option>
        {#each transactionModal.availableAccounts as account (account.id)}
          <option value={account.id}>
            {account.name}{account.archived ? "（アーカイブ済）" : ""}
          </option>
        {/each}
      </select>
      <label for="dialog-transaction-account" class="active">
        {transactionModal.isTransfer ? "振替元の口座" : "口座"}
      </label>
      <i aria-hidden="true">arrow_drop_down</i>
    </div>

    {#if transactionModal.isTransfer}
      <div class="field label suffix border no-margin">
        <select
          id="dialog-transaction-to-account"
          bind:value={transactionModal.toAccountId}
          required
        >
          <option value={UNLINKED_ACCOUNT_FILTER_VALUE}>
            口座なし（片側振替）
          </option>
          {#each transactionModal.availableToAccounts as account (account.id)}
            <option value={account.id}>
              {account.name}{account.archived ? "（アーカイブ済）" : ""}
            </option>
          {/each}
        </select>
        <label for="dialog-transaction-to-account" class="active">
          振替先の口座
        </label>
        <i aria-hidden="true">arrow_drop_down</i>
      </div>
    {:else}
      <div class="category-select-row">
        <div class="field label suffix border no-margin max">
          <select
            id="dialog-transaction-category"
            bind:value={transactionModal.categoryId}
          >
            <option value="">未分類</option>
            {#each orderedModalCategories as item (item.category.id)}
              <option value={item.category.id}>
                {item.depth === 1 ? `　└ ${item.label}` : item.label}
              </option>
            {/each}
          </select>
          <label for="dialog-transaction-category" class="active"
            >カテゴリ</label
          >
          <i aria-hidden="true">arrow_drop_down</i>
        </div>
        <button
          type="button"
          class="border small category-add-trigger"
          aria-expanded={showInlineCategoryCreator}
          onclick={() =>
            (showInlineCategoryCreator = !showInlineCategoryCreator)}
        >
          <i aria-hidden="true">{showInlineCategoryCreator ? "close" : "add"}</i
          >
          <span>新規</span>
        </button>
      </div>

      {#if showInlineCategoryCreator}
        <FieldCategoryCreator
          kind={transactionModal.type === "income" ? "income" : "expense"}
          compact
          onCreated={handleInlineCategoryCreated}
          onCancel={() => (showInlineCategoryCreator = false)}
        />
      {/if}
    {/if}

    <div class="field label border no-margin">
      <input
        type="text"
        id="dialog-transaction-payee"
        bind:value={transactionModal.payee}
        placeholder=" "
      />
      <label
        for="dialog-transaction-payee"
        class:active={transactionModal.payee.length > 0}
      >
        {transactionModal.isTransfer ? "振替メモ・経由先" : "支出先 / 入金元"}
      </label>
    </div>

    <div class="field label border no-margin">
      <input
        type="text"
        id="dialog-transaction-description"
        bind:value={transactionModal.description}
        placeholder=" "
      />
      <label
        for="dialog-transaction-description"
        class:active={transactionModal.description.length > 0}
      >
        説明
      </label>
    </div>

    {#if transactionModal.isEditing && transactionModal.confirmingDelete}
      <article class="error-container no-margin delete-confirm-bar">
        <div class="row wrap no-margin">
          <span class="max bold"
            >この取引を削除しますか？（生ログは保持されます）</span
          >
          <button
            type="button"
            class="transparent link"
            onclick={() => transactionModal.cancelDelete()}
          >
            やめる
          </button>
          <button
            type="button"
            class="error"
            disabled={transactionModal.isSubmitting}
            onclick={() => void transactionModal.confirmDelete()}
          >
            <i aria-hidden="true">delete</i>
            <span>削除を確定</span>
          </button>
        </div>
      </article>
    {/if}

    <nav class="row wrap no-margin dialog-actions">
      {#if transactionModal.isEditing && !transactionModal.confirmingDelete}
        <button
          type="button"
          class="transparent error-text"
          disabled={transactionModal.isSubmitting}
          onclick={() => transactionModal.requestDelete()}
        >
          <i aria-hidden="true">delete</i>
          <span>削除</span>
        </button>
      {/if}
      <div class="max"></div>
      <button
        type="button"
        class="transparent link"
        onclick={() => transactionModal.close()}
      >
        キャンセル
      </button>
      <button
        type="submit"
        class="primary"
        disabled={transactionModal.isSubmitting}
      >
        <i aria-hidden="true">{transactionModal.isEditing ? "save" : "add"}</i>
        <span>{transactionModal.isEditing ? "変更を保存" : "取引を追加"}</span>
      </button>
    </nav>
  </form>
</dialog>

<style>
  .transaction-dialog {
    inset: 50% auto auto 50%;
    inline-size: min(92vw, 31rem);
    min-inline-size: 0;
    max-block-size: min(88dvh, 48rem);
    padding-block-end: calc(1.5rem + var(--bottom, 0px));
    transform: translate(-50%, calc(-50% - 1.5rem));
  }

  .transaction-dialog:is(:global(.active), [open]) {
    transform: translate(-50%, -50%);
  }

  .dialog-header {
    min-block-size: 3rem;
  }

  .transaction-form {
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
    padding-block-start: 0.75rem;
  }

  .type-selector {
    inline-size: 100%;
  }

  .validation-message {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.9rem;
  }

  .delete-confirm-bar {
    padding: 0.75rem;
  }

  .dialog-actions {
    gap: 0.5rem;
    padding-block-start: 0.25rem;
  }

  .category-select-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .category-add-trigger {
    flex: 0 0 auto;
    white-space: nowrap;
  }
</style>
