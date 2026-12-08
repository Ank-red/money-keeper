<script lang="ts">
  import type { Account, AccountType } from "../core/types";
  import { ledgerState } from "../states/ledgerState.svelte";

  const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
    cash: "現金",
    bank: "銀行口座",
    debit: "デビットカード",
    credit: "クレジットカード",
    emoney: "電子マネー",
  };

  const ACCOUNT_ICON_OPTIONS: readonly { value: string; label: string }[] = [
    { value: "payments", label: "現金" },
    { value: "account_balance", label: "銀行" },
    { value: "credit_card", label: "カード" },
    { value: "contactless", label: "電子マネー" },
    { value: "account_balance_wallet", label: "ウォレット" },
    { value: "savings", label: "貯蓄" },
  ];

  let showArchived = $state(false);
  let showForm = $state(false);
  let editingAccountId = $state<string | null>(null);
  let nameInput = $state("");
  let typeInput = $state<AccountType>("bank");
  let initialBalanceInput = $state("0");
  let iconInput = $state("account_balance");
  let colorInput = $state("#3b7960");
  let formError = $state<string | null>(null);
  let feedbackMessage = $state<string | null>(null);
  let isSaving = $state(false);

  const visibleBalances = $derived(
    ledgerState.allAccountBalances.filter(
      (summary) => showArchived || !summary.archived,
    ),
  );

  const accountById = $derived(
    new Map(ledgerState.accounts.map((account) => [account.id, account])),
  );

  const openCreateForm = () => {
    editingAccountId = null;
    nameInput = "";
    typeInput = "bank";
    initialBalanceInput = "0";
    iconInput = "account_balance";
    colorInput = "#3b7960";
    formError = null;
    showForm = true;
  };

  const openEditForm = (account: Account) => {
    editingAccountId = account.id;
    nameInput = account.name;
    typeInput = account.type;
    initialBalanceInput = String(account.initialBalance);
    iconInput = account.icon ?? "account_balance_wallet";
    colorInput = account.color ?? "#3b7960";
    formError = null;
    showForm = true;
  };

  const closeForm = () => {
    showForm = false;
    editingAccountId = null;
    formError = null;
  };

  const handleSave = async (event: SubmitEvent) => {
    event.preventDefault();
    if (isSaving) {
      return;
    }
    formError = null;
    feedbackMessage = null;

    const parsedBalance = Number(initialBalanceInput);
    if (!Number.isFinite(parsedBalance)) {
      formError = "初期残高は数値で入力してください。";
      return;
    }

    isSaving = true;
    try {
      const saved = await ledgerState.saveAccount({
        id: editingAccountId ?? undefined,
        name: nameInput,
        type: typeInput,
        initialBalance: parsedBalance,
        icon: iconInput,
        color: colorInput,
      });
      feedbackMessage = editingAccountId
        ? `口座「${saved.name}」を更新しました。`
        : `口座「${saved.name}」を追加しました。`;
      closeForm();
    } catch (err) {
      formError =
        err instanceof Error ? err.message : "口座の保存に失敗しました。";
    } finally {
      isSaving = false;
    }
  };

  const handleDelete = async (accountId: string, accountName: string) => {
    feedbackMessage = null;
    const res = await ledgerState.deleteAccount(accountId);
    if (!res.deleted) {
      feedbackMessage = res.reason ?? "口座を削除できませんでした。";
      return;
    }
    feedbackMessage = `口座「${accountName}」を削除しました。`;
  };
</script>

<section id="page-accounts" class="accounts-page">
  <header class="row wrap no-margin accounts-header">
    <h3 class="max no-margin">口座と残高</h3>
    <button type="button" class="primary" onclick={openCreateForm}>
      <i aria-hidden="true">add</i>
      <span>口座を追加</span>
    </button>
  </header>

  <article class="fill no-margin summary-banner">
    <div class="row wrap no-margin">
      <div class="max">
        <div class="small-text">有効口座の総資産残高</div>
        <h4 class="bold no-margin">
          ¥{ledgerState.totalAssets.toLocaleString()}
        </h4>
      </div>
      <label class="switch">
        <input type="checkbox" bind:checked={showArchived} />
        <span>アーカイブ口座も表示</span>
      </label>
    </div>
  </article>

  {#if feedbackMessage}
    <article class="no-margin secondary-container">
      <div class="row no-margin">
        <i class="small" aria-hidden="true">info</i>
        <span class="max">{feedbackMessage}</span>
        <button
          type="button"
          class="circle transparent small"
          aria-label="通知を閉じる"
          onclick={() => (feedbackMessage = null)}
        >
          <i aria-hidden="true">close</i>
        </button>
      </div>
    </article>
  {/if}

  {#if showForm}
    <article class="no-margin border account-form-card">
      <header class="row no-margin">
        <h5 class="max no-margin">
          {editingAccountId ? "口座を編集" : "新しい口座を作成"}
        </h5>
        <button
          type="button"
          class="circle transparent"
          aria-label="閉じる"
          onclick={closeForm}
        >
          <i aria-hidden="true">close</i>
        </button>
      </header>

      <form class="account-form" onsubmit={handleSave} novalidate>
        {#if formError}
          <p class="error-text no-margin" role="alert">{formError}</p>
        {/if}

        <div class="grid no-margin">
          <div class="s12 m6">
            <div class="field label border no-margin">
              <input
                type="text"
                id="account-name-input"
                bind:value={nameInput}
                placeholder=" "
                required
              />
              <label
                for="account-name-input"
                class:active={nameInput.length > 0}
              >
                口座名
              </label>
            </div>
          </div>

          <div class="s12 m6">
            <div class="field label suffix border no-margin">
              <select id="account-type-select" bind:value={typeInput}>
                <option value="cash">現金</option>
                <option value="bank">銀行口座</option>
                <option value="debit">デビットカード</option>
                <option value="credit">クレジットカード</option>
                <option value="emoney">電子マネー</option>
              </select>
              <label for="account-type-select" class="active">口座種別</label>
              <i aria-hidden="true">arrow_drop_down</i>
            </div>
          </div>

          <div class="s12 m4">
            <div class="field label border no-margin">
              <input
                type="number"
                id="account-balance-input"
                bind:value={initialBalanceInput}
                step="1"
                placeholder=" "
              />
              <label for="account-balance-input" class="active">
                初期残高（円）
              </label>
            </div>
          </div>

          <div class="s12 m4">
            <div class="field label suffix border no-margin">
              <select id="account-icon-select" bind:value={iconInput}>
                {#each ACCOUNT_ICON_OPTIONS as opt (opt.value)}
                  <option value={opt.value}>{opt.label}</option>
                {/each}
              </select>
              <label for="account-icon-select" class="active">アイコン</label>
              <i aria-hidden="true">arrow_drop_down</i>
            </div>
          </div>

          <div class="s12 m4">
            <div class="field label border no-margin">
              <input
                type="color"
                id="account-color-input"
                bind:value={colorInput}
              />
              <label for="account-color-input" class="active"
                >アクセント色</label
              >
            </div>
          </div>
        </div>

        <nav class="right-align no-margin">
          <button type="button" class="transparent link" onclick={closeForm}>
            キャンセル
          </button>
          <button type="submit" class="primary" disabled={isSaving}>
            <i aria-hidden="true">save</i>
            <span>{editingAccountId ? "更新する" : "作成する"}</span>
          </button>
        </nav>
      </form>
    </article>
  {/if}

  <div class="grid no-margin">
    {#each visibleBalances as summary, index (summary.accountId)}
      {@const account = accountById.get(summary.accountId)}
      <article
        class="s12 m6 fill account-card"
        class:archived={summary.archived}
      >
        <div class="row no-margin account-card-top">
          <span
            class="account-avatar"
            style:background-color={account?.color ??
              "var(--primary-container)"}
          >
            <i aria-hidden="true">{account?.icon ?? "account_balance_wallet"}</i
            >
          </span>
          <div class="max account-title-wrap">
            <div class="row no-margin">
              <h6 class="bold no-margin">{summary.accountName}</h6>
              {#if summary.archived}
                <span class="chip small">アーカイブ</span>
              {/if}
            </div>
            <div class="small-text">
              {ACCOUNT_TYPE_LABELS[summary.accountType]}
            </div>
          </div>
          <div class="right-align account-balance-value">
            <div class="small-text">現在残高</div>
            <div
              class="bold large-text"
              class:error-text={summary.currentBalance < 0}
            >
              ¥{summary.currentBalance.toLocaleString()}
            </div>
          </div>
        </div>

        <div class="account-breakdown">
          <span>初期: ¥{summary.initialBalance.toLocaleString()}</span>
          <span>収入: +¥{summary.incomeTotal.toLocaleString()}</span>
          <span>支出: -¥{summary.expenseTotal.toLocaleString()}</span>
          <span>振替入: +¥{summary.transferInTotal.toLocaleString()}</span>
          <span>振替出: -¥{summary.transferOutTotal.toLocaleString()}</span>
        </div>

        {#if account}
          <nav class="row wrap no-margin account-actions">
            <button
              type="button"
              class="circle transparent small"
              aria-label="上へ移動"
              disabled={index === 0}
              onclick={() =>
                void ledgerState.moveAccount(account.id, "up", {
                  visibleOnly: !showArchived,
                })}
            >
              <i aria-hidden="true">arrow_upward</i>
            </button>
            <button
              type="button"
              class="circle transparent small"
              aria-label="下へ移動"
              disabled={index === visibleBalances.length - 1}
              onclick={() =>
                void ledgerState.moveAccount(account.id, "down", {
                  visibleOnly: !showArchived,
                })}
            >
              <i aria-hidden="true">arrow_downward</i>
            </button>
            <div class="max"></div>
            <button
              type="button"
              class="transparent small"
              onclick={() => openEditForm(account)}
            >
              <i aria-hidden="true">edit</i>
              <span>編集</span>
            </button>
            <button
              type="button"
              class="transparent small"
              onclick={() => void ledgerState.toggleAccountArchived(account.id)}
            >
              <i aria-hidden="true"
                >{account.archived ? "unarchive" : "archive"}</i
              >
              <span>{account.archived ? "復元" : "アーカイブ"}</span>
            </button>
            <button
              type="button"
              class="transparent small error-text"
              onclick={() => void handleDelete(account.id, account.name)}
            >
              <i aria-hidden="true">delete</i>
              <span>削除</span>
            </button>
          </nav>
        {/if}
      </article>
    {/each}
  </div>
</section>

<style lang="scss">
  .accounts-page {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }

  .accounts-header {
    padding: 0;
    min-block-size: auto;
    gap: 0.75rem;
  }

  .account-form {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    margin-block-start: 0.75rem;
  }

  .account-card {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-inline-size: 0;
  }

  .account-card.archived {
    opacity: 0.68;
  }

  .account-card-top {
    gap: 0.75rem;
  }

  .account-avatar {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: 2.75rem;
    block-size: 2.75rem;
    border-radius: 50%;
    color: #fff;
    flex-shrink: 0;
  }

  .account-title-wrap {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .account-balance-value {
    white-space: nowrap;
  }

  .account-breakdown {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 0.875rem;
    font-size: 0.82rem;
    opacity: 0.85;
  }

  .account-actions {
    gap: 0.25rem;
    padding-block-start: 0.25rem;
    border-block-start: 1px solid var(--outline-variant);
  }
</style>
