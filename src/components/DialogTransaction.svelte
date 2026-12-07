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
  <header class="row">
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

  <form class="transaction-form" onsubmit={handleSubmit} novalidate>
    <nav class="group connected type-selector" aria-label="取引種別">
      {#each transactionTypes as item (item.value)}
        <button
          type="button"
          class="max"
          class:fill={transactionModal.type === item.value}
          class:border={transactionModal.type !== item.value}
          aria-pressed={transactionModal.type === item.value}
          onclick={() => transactionModal.setType(item.value)}
        >
          <i>{item.icon}</i>
          <span>{item.label}</span>
        </button>
      {/each}
    </nav>

    {#if transactionModal.validationError}
      <p class="error-text validation-message" role="alert">
        <i>error</i>
        <span>{transactionModal.validationError}</span>
      </p>
    {/if}

    <div class="field label border">
      <input
        type="date"
        id="dialog-transaction-date"
        bind:value={transactionModal.date}
        required
      />
      <label for="dialog-transaction-date">日付</label>
    </div>

    <div class="field label border">
      <input
        type="number"
        id="dialog-transaction-amount"
        bind:value={transactionModal.amountInput}
        min="1"
        step="1"
        inputmode="numeric"
        required
      />
      <label for="dialog-transaction-amount">金額（円）</label>
    </div>

    <div class="field label border">
      <select
        id="dialog-transaction-account"
        bind:value={transactionModal.accountId}
        required
      >
        {#each ledgerState.activeAccounts as account (account.id)}
          <option value={account.id}>{account.name}</option>
        {/each}
      </select>
      <label for="dialog-transaction-account">
        {transactionModal.isTransfer ? "振替元の口座" : "口座"}
      </label>
    </div>

    {#if transactionModal.isTransfer}
      <div class="field label border">
        <select
          id="dialog-transaction-to-account"
          bind:value={transactionModal.toAccountId}
          required
        >
          {#each ledgerState.activeAccounts as account (account.id)}
            <option value={account.id}>{account.name}</option>
          {/each}
        </select>
        <label for="dialog-transaction-to-account">振替先の口座</label>
      </div>
    {:else}
      <div class="field label border">
        <select
          id="dialog-transaction-category"
          bind:value={transactionModal.categoryId}
        >
          {#each transactionModal.availableCategories as category (category.id)}
            <option value={category.id}>{category.name}</option>
          {/each}
        </select>
        <label for="dialog-transaction-category">カテゴリ</label>
      </div>
    {/if}

    <div class="field label border">
      <input
        type="text"
        id="dialog-transaction-payee"
        bind:value={transactionModal.payee}
      />
      <label for="dialog-transaction-payee">
        {transactionModal.isTransfer ? "振替メモ・経由先" : "支出先 / 入金元"}
      </label>
    </div>

    <div class="field label border">
      <input
        type="text"
        id="dialog-transaction-description"
        bind:value={transactionModal.description}
      />
      <label for="dialog-transaction-description">説明</label>
    </div>

    <nav class="right-align">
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
    width: min(92vw, 30rem);
  }

  .transaction-form {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    margin-top: 1rem;
  }

  .type-selector {
    width: 100%;
  }

  .validation-message {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    font-size: 0.9rem;
  }

  .field {
    margin: 0;
  }
</style>
