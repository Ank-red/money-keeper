<script lang="ts">
  import type { TransactionType } from "../core/types";
  import { ledgerState } from "../states/ledgerState.svelte";
  import {
    TRANSACTION_DIALOG_ID,
    transactionModal,
  } from "../states/transactionModal.svelte";

  const transactionTypes: readonly {
    value: TransactionType;
    label: string;
    icon: string;
  }[] = [
    { value: "expense", label: "支出", icon: "remove_circle" },
    { value: "income", label: "収入", icon: "add_circle" },
    { value: "transfer", label: "振替", icon: "swap_horiz" },
  ];

  const handleSubmit = (event: SubmitEvent) => {
    event.preventDefault();
    void transactionModal.submit();
  };
</script>

<dialog id={TRANSACTION_DIALOG_ID} class="transaction-dialog">
  <header class="row no-margin dialog-header">
    <h5 class="max no-margin">新しい取引を追加</h5>
    <button
      type="button"
      class="circle transparent"
      aria-label="閉じる"
      onclick={() => transactionModal.close()}
    >
      <i>close</i>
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
          <i>{item.icon}</i>
          <span>{item.label}</span>
        </button>
      {/each}
    </nav>

    {#if transactionModal.validationError}
      <p class="error-text validation-message no-margin" role="alert">
        <i>error</i>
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

    <div class="field label border no-margin">
      <select
        id="dialog-transaction-account"
        bind:value={transactionModal.accountId}
        required
      >
        {#each ledgerState.activeAccounts as account (account.id)}
          <option value={account.id}>{account.name}</option>
        {/each}
      </select>
      <label for="dialog-transaction-account" class="active">
        {transactionModal.isTransfer ? "振替元の口座" : "口座"}
      </label>
    </div>

    {#if transactionModal.isTransfer}
      <div class="field label border no-margin">
        <select
          id="dialog-transaction-to-account"
          bind:value={transactionModal.toAccountId}
          required
        >
          {#each ledgerState.activeAccounts as account (account.id)}
            <option value={account.id}>{account.name}</option>
          {/each}
        </select>
        <label for="dialog-transaction-to-account" class="active">
          振替先の口座
        </label>
      </div>
    {:else}
      <div class="field label border no-margin">
        <select
          id="dialog-transaction-category"
          bind:value={transactionModal.categoryId}
        >
          {#each transactionModal.availableCategories as category (category.id)}
            <option value={category.id}>{category.name}</option>
          {/each}
        </select>
        <label for="dialog-transaction-category" class="active">カテゴリ</label>
      </div>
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

    <nav class="right-align no-margin dialog-actions">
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
        <i>add</i>
        <span>取引を追加</span>
      </button>
    </nav>
  </form>
</dialog>

<style lang="scss">
  .transaction-dialog {
    inline-size: min(92vw, 30rem);
    min-inline-size: 0;
    max-block-size: min(86dvh, 44rem);
    inset: 50% auto auto 50%;
    transform: translate(-50%, calc(-50% - 1.5rem));
    padding-block-end: calc(1.5rem + var(--bottom, 0px));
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

  .dialog-actions {
    padding-block-start: 0.25rem;
  }
</style>
