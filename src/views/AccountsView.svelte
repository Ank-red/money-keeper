<script lang="ts">
  import {
    type Account,
    type AccountCategory,
    type AccountLinkBehavior,
    DEFAULT_ACCOUNT_CATEGORY_IDS,
  } from "../core/types";
  import { ledgerState } from "../states/ledgerState.svelte";

  const ACCOUNT_ICON_OPTIONS: readonly { value: string; label: string }[] = [
    { value: "payments", label: "現金" },
    { value: "account_balance", label: "銀行" },
    { value: "credit_card", label: "カード" },
    { value: "contactless", label: "電子マネー" },
    { value: "account_balance_wallet", label: "ウォレット" },
    { value: "savings", label: "貯蓄・積立" },
    { value: "swap_horiz", label: "通過枠・連携" },
  ];

  const LINK_BEHAVIOR_LABELS: Record<AccountLinkBehavior, string> = {
    none: "連動なし（独立口座）",
    merge_detail: "連動先へ名目・内訳を引き継ぎ（デビット・通販等）",
    auto_transfer: "連動先との同額逆符号を自動振替統合",
  };

  let showArchived = $state(false);
  let showForm = $state(false);
  let showCategoryPanel = $state(false);

  // 口座フォーム
  let editingAccountId = $state<string | null>(null);
  let nameInput = $state("");
  let categoryIdInput = $state<string>(DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash);
  let initialBalanceInput = $state("0");
  let linkBehaviorInput = $state<AccountLinkBehavior>("none");
  let linkedAccountIdInput = $state<string>("");
  let iconInput = $state("account_balance");
  let colorInput = $state("#3b7960");
  let formError = $state<string | null>(null);

  // 口座カテゴリフォーム
  let editingAccCategoryId = $state<string | null>(null);
  let accCatNameInput = $state("");
  let accCatIconInput = $state("account_balance_wallet");
  let accCatShowBalance = $state(true);
  let accCatIncludeTotal = $state(true);
  let accCatIncludeSpendable = $state(true);
  let accCatError = $state<string | null>(null);

  let feedbackMessage = $state<string | null>(null);
  let isSaving = $state(false);

  const visibleBalances = $derived(
    ledgerState.allAccountBalances.filter(
      (summary) => showArchived || !summary.archived,
    ),
  );

  const accountById = $derived(ledgerState.accountsById);

  const linkTargetCandidates = $derived(
    ledgerState.sortedAccounts.filter(
      (acc) => !acc.archived && acc.id !== editingAccountId,
    ),
  );

  const openCreateForm = () => {
    editingAccountId = null;
    nameInput = "";
    categoryIdInput =
      ledgerState.sortedAccountCategories[0]?.id ??
      DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash;
    initialBalanceInput = "0";
    linkBehaviorInput = "none";
    linkedAccountIdInput = "";
    iconInput = "account_balance";
    colorInput = "#3b7960";
    formError = null;
    showForm = true;
  };

  const openEditForm = (account: Account) => {
    editingAccountId = account.id;
    nameInput = account.name;
    categoryIdInput = account.categoryId;
    initialBalanceInput = String(account.initialBalance);
    linkBehaviorInput = account.linkBehavior;
    linkedAccountIdInput = account.linkedAccountId ?? "";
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
    if (linkBehaviorInput !== "none" && !linkedAccountIdInput) {
      formError = "連動ルールを有効にする場合は連動先口座を選択してください。";
      return;
    }

    isSaving = true;
    try {
      const saved = await ledgerState.saveAccount({
        id: editingAccountId ?? undefined,
        name: nameInput,
        categoryId: categoryIdInput,
        initialBalance: parsedBalance,
        linkBehavior: linkBehaviorInput,
        linkedAccountId:
          linkBehaviorInput === "none" ? null : linkedAccountIdInput || null,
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

  // 口座カテゴリ CRUD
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
    feedbackMessage = null;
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
      feedbackMessage = editingAccCategoryId
        ? `口座カテゴリ「${saved.name}」を更新しました。`
        : `口座カテゴリ「${saved.name}」を追加しました。`;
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
    feedbackMessage = null;
    const res = await ledgerState.deleteAccountCategory(cat.id);
    if (!res.deleted) {
      feedbackMessage = res.reason ?? "口座カテゴリを削除できませんでした。";
      return;
    }
    if (editingAccCategoryId === cat.id) {
      resetAccCategoryForm();
    }
    feedbackMessage = `口座カテゴリ「${cat.name}」を削除しました。`;
  };
</script>

<section id="page-accounts" class="accounts-page">
  <header class="row wrap no-margin accounts-header">
    <h3 class="max no-margin">口座と残高</h3>
    <button
      type="button"
      class="border"
      onclick={() => (showCategoryPanel = !showCategoryPanel)}
    >
      <i aria-hidden="true">category</i>
      <span
        >{showCategoryPanel ? "口座カテゴリを閉じる" : "口座カテゴリ管理"}</span
      >
    </button>
    <button type="button" class="primary" onclick={openCreateForm}>
      <i aria-hidden="true">add</i>
      <span>口座を追加</span>
    </button>
  </header>

  <article class="fill no-margin summary-banner">
    <div class="summary-metrics-grid">
      <div class="summary-metric">
        <div class="small-text">今すぐ使える残高（流動）</div>
        <h4 class="bold no-margin primary-text">
          ¥{ledgerState.spendableBalance.toLocaleString()}
        </h4>
      </div>
      <div class="summary-metric">
        <div class="small-text">総資産残高（ロック貯蓄含む）</div>
        <h4 class="bold no-margin">
          ¥{ledgerState.totalAssets.toLocaleString()}
        </h4>
      </div>
      <div class="summary-toggle">
        <label class="switch">
          <input type="checkbox" bind:checked={showArchived} />
          <span>アーカイブ口座も表示</span>
        </label>
      </div>
    </div>
  </article>

  {#if feedbackMessage}
    <article class="no-margin secondary-container">
      <div class="row">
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

  {#if showCategoryPanel}
    <article class="no-margin border account-category-panel">
      <div class="row wrap no-margin">
        <h5 class="max no-margin">口座カテゴリ管理</h5>
        <button
          type="button"
          class="circle transparent small"
          aria-label="口座カテゴリ管理を閉じる"
          onclick={() => (showCategoryPanel = false)}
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
                    {cat.includeInTotalAssets
                      ? "総資産に含む"
                      : "総資産から除外"}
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
          {editingAccCategoryId
            ? "口座カテゴリを編集"
            : "新しい口座カテゴリを追加"}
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
                {#each ACCOUNT_ICON_OPTIONS as opt (opt.value)}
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
            <span
              >{editingAccCategoryId
                ? "カテゴリを更新"
                : "カテゴリを追加"}</span
            >
          </button>
        </nav>
      </form>
    </article>
  {/if}

  {#if showForm}
    <article class="no-margin border account-form-card">
      <nav>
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
      </nav>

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
              <select id="account-category-select" bind:value={categoryIdInput}>
                {#each ledgerState.sortedAccountCategories as accCat (accCat.id)}
                  <option value={accCat.id}>{accCat.name}</option>
                {/each}
              </select>
              <label for="account-category-select" class="active">
                口座カテゴリ
              </label>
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
            <label class="color-swatch-field" for="account-color-input">
              <span class="small-text">アクセント色</span>
              <span class="color-swatch-control">
                <input
                  type="color"
                  id="account-color-input"
                  class="color-swatch-input"
                  bind:value={colorInput}
                />
                <span class="small-text color-hex-label">{colorInput}</span>
              </span>
            </label>
          </div>

          <div class="s12 m6">
            <div class="field label suffix border no-margin">
              <select
                id="account-link-behavior-select"
                bind:value={linkBehaviorInput}
              >
                <option value="none">{LINK_BEHAVIOR_LABELS.none}</option>
                <option value="merge_detail">
                  {LINK_BEHAVIOR_LABELS.merge_detail}
                </option>
                <option value="auto_transfer">
                  {LINK_BEHAVIOR_LABELS.auto_transfer}
                </option>
              </select>
              <label for="account-link-behavior-select" class="active">
                自動名寄せ・連動ルール
              </label>
              <i aria-hidden="true">arrow_drop_down</i>
            </div>
          </div>

          {#if linkBehaviorInput !== "none"}
            <div class="s12 m6">
              <div class="field label suffix border no-margin">
                <select
                  id="account-linked-target-select"
                  bind:value={linkedAccountIdInput}
                >
                  <option value="">連動先口座を選択...</option>
                  {#each linkTargetCandidates as cand (cand.id)}
                    <option value={cand.id}>{cand.name}</option>
                  {/each}
                </select>
                <label for="account-linked-target-select" class="active">
                  連動先口座
                </label>
                <i aria-hidden="true">arrow_drop_down</i>
              </div>
            </div>
          {/if}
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
      {@const linkedName = account?.linkedAccountId
        ? ledgerState.getAccountName(account.linkedAccountId)
        : null}
      <article
        class="s12 m6 fill account-card"
        class:archived={summary.archived}
      >
        <div class="account-card-top">
          <span
            class="account-avatar"
            style:background-color={account?.color ??
              "var(--primary-container)"}
          >
            <i aria-hidden="true">
              {account?.icon ?? "account_balance_wallet"}
            </i>
          </span>
          <div class="account-title-wrap">
            <div class="account-name-row">
              <h6 class="bold no-margin">{summary.accountName}</h6>
              {#if summary.archived}
                <span class="chip tiny">アーカイブ</span>
              {/if}
              {#if summary.showBalance && !summary.includeInSpendable}
                <span class="chip tiny">ロック貯蓄</span>
              {/if}
              {#if !summary.showBalance}
                <span class="chip tiny">通過枠</span>
              {/if}
            </div>
            <div class="small-text">
              {summary.categoryName}
            </div>
            {#if account && account.linkBehavior !== "none" && linkedName}
              <div class="small-text primary-text">
                連動先: {linkedName}（{account.linkBehavior === "merge_detail"
                  ? "名目マージ"
                  : "自動振替"}）
              </div>
            {/if}
          </div>
          <div class="right-align account-balance-value">
            {#if summary.showBalance}
              <div class="small-text">現在残高</div>
              <div
                class="bold large-text"
                class:error-text={summary.currentBalance < 0}
              >
                ¥{summary.currentBalance.toLocaleString()}
              </div>
            {:else}
              <div class="small-text">残高表示オフ</div>
              <div class="small-text bold">明細管理のみ</div>
            {/if}
          </div>
        </div>

        {#if summary.showBalance}
          <div class="account-breakdown">
            <span>初期: ¥{summary.initialBalance.toLocaleString()}</span>
            <span>収入: +¥{summary.incomeTotal.toLocaleString()}</span>
            <span>支出: -¥{summary.expenseTotal.toLocaleString()}</span>
            <span>振替入: +¥{summary.transferInTotal.toLocaleString()}</span>
            <span>振替出: -¥{summary.transferOutTotal.toLocaleString()}</span>
          </div>
        {/if}

        {#if account}
          <nav class="row wrap account-actions">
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
              <i aria-hidden="true">
                {account.archived ? "unarchive" : "archive"}
              </i>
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
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    padding: 0;
    min-block-size: auto;
    gap: 0.75rem;
  }

  .accounts-header :global(h3) {
    flex: 1 0 auto;
    white-space: nowrap;
  }

  .summary-metrics-grid {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 1rem 1.75rem;
  }

  .summary-metric {
    flex: 1 1 12rem;
    min-inline-size: 0;
  }

  .summary-toggle {
    flex: 0 0 auto;
  }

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

  .color-swatch-field {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    padding: 0.4rem 0.75rem;
    border: 1px solid var(--outline);
    border-radius: 0.5rem;
    min-block-size: 3rem;
    justify-content: center;
  }

  .color-swatch-control {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .color-swatch-input {
    inline-size: 2.25rem;
    block-size: 1.5rem;
    padding: 0;
    border: 1px solid var(--outline-variant);
    border-radius: 0.25rem;
    background: transparent;
    cursor: pointer;
  }

  .color-hex-label {
    font-family: monospace;
    opacity: 0.85;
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
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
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
    flex: 1 1 10rem;
    min-inline-size: 0;
    overflow-wrap: anywhere;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .account-name-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem;
  }

  .account-balance-value {
    flex-shrink: 0;
    white-space: nowrap;
    margin-inline-start: auto;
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

  .chip.tiny {
    block-size: 1.25rem;
    padding: 0 0.45rem;
    font-size: 0.72rem;
  }
</style>
