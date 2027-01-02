<script lang="ts">
  import { Callout, Dialog, Icon, SegmentedButton } from "aquarim/svelte";
  import { tick } from "svelte";
  import type { Category, TransactionType } from "../core/types.ts";
  import { UNLINKED_ACCOUNT_FILTER_VALUE } from "../core/types.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";
  import { transactionModal } from "../states/transactionDialogState.svelte.ts";
  import FieldCategoryCreator from "./FieldCategoryCreator.svelte";

  let showInlineCategoryCreator = $state(false);
  let amountInputEl = $state<HTMLInputElement | null>(null);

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

  $effect(() => {
    if (transactionModal.isOpen) {
      void tick().then(() => {
        amountInputEl?.focus();
      });
    } else {
      showInlineCategoryCreator = false;
    }
  });

  const handleSubmit = (event: SubmitEvent) => {
    event.preventDefault();
    void transactionModal.submit();
  };
</script>

<Dialog
  bind:open={
    () => transactionModal.isOpen,
    (nextOpen) => {
      if (!nextOpen && transactionModal.isOpen) {
        transactionModal.close();
      }
    }
  }
  title={transactionModal.isEditing ? "取引を編集" : "新しい取引を追加"}
  icon={transactionModal.isEditing ? "edit" : "add_circle"}
  size="md"
>
  <form class="mk-scope transaction-form" onsubmit={handleSubmit} novalidate>
    <SegmentedButton
      ariaLabel="取引種別"
      options={transactionTypes}
      bind:value={
        () => transactionModal.type,
        (next) => transactionModal.setType(next as TransactionType)
      }
    />

    {#if transactionModal.validationError}
      <Callout tone="error">
        {transactionModal.validationError}
      </Callout>
    {/if}

    <div class="field label border no-margin">
      <input
        type="date"
        id="dialog-transaction-date"
        bind:value={transactionModal.date}
        required
      />
      <label for="dialog-transaction-date">日付</label>
    </div>

    <div class="field label border no-margin">
      <input
        bind:this={amountInputEl}
        type="number"
        id="dialog-transaction-amount"
        bind:value={transactionModal.amountInput}
        placeholder="0"
        min="1"
        step="1"
        inputmode="numeric"
        required
      />
      <label for="dialog-transaction-amount">金額（円）</label>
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
      <label for="dialog-transaction-account">
        {transactionModal.isTransfer ? "振替元の口座" : "口座"}
      </label>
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
        <label for="dialog-transaction-to-account">振替先の口座</label>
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
          <label for="dialog-transaction-category">カテゴリ</label>
        </div>
        <button
          type="button"
          class="border small category-add-trigger"
          aria-expanded={showInlineCategoryCreator}
          onclick={() =>
            (showInlineCategoryCreator = !showInlineCategoryCreator)}
        >
          <Icon name={showInlineCategoryCreator ? "close" : "add"} />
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
        placeholder={transactionModal.isTransfer
          ? "例: ATM引出・チャージ"
          : "例: スーパー・給与"}
      />
      <label for="dialog-transaction-payee">
        {transactionModal.isTransfer ? "振替メモ・経由先" : "支出先 / 入金元"}
      </label>
    </div>

    <div class="field label border no-margin">
      <input
        type="text"
        id="dialog-transaction-description"
        bind:value={transactionModal.description}
        placeholder="メモ（任意）"
      />
      <label for="dialog-transaction-description">説明</label>
    </div>

    {#if transactionModal.isEditing && transactionModal.confirmingDelete}
      <article class="error-container no-margin delete-confirm-bar">
        <div class="row wrap no-margin">
          <span class="max bold">
            この取引を削除しますか？（生ログは保持されます）
          </span>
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
            <Icon name="delete" />
            <span>削除を確定</span>
          </button>
        </div>
      </article>
    {/if}

    <div class="row wrap no-margin dialog-actions">
      {#if transactionModal.isEditing && !transactionModal.confirmingDelete}
        <button
          type="button"
          class="transparent error-text"
          disabled={transactionModal.isSubmitting}
          onclick={() => transactionModal.requestDelete()}
        >
          <Icon name="delete" />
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
        <Icon name={transactionModal.isEditing ? "save" : "add"} />
        <span>{transactionModal.isEditing ? "変更を保存" : "取引を追加"}</span>
      </button>
    </div>
  </form>
</Dialog>

<style>
  .transaction-form {
    display: flex;
    flex-direction: column;
    gap: 0.85rem;
  }

  .delete-confirm-bar {
    padding: 0.75rem;
  }

  .dialog-actions {
    gap: 0.5rem;
    padding-block-start: 0.35rem;
  }

  .category-select-row {
    display: flex;
    align-items: flex-end;
    gap: 0.5rem;
  }

  .category-add-trigger {
    flex: 0 0 auto;
    min-block-size: 2.5rem;
    white-space: nowrap;
  }
</style>
