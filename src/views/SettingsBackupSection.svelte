<script lang="ts">
  import type { BackupSummaryCounts } from "../core/backup.ts";
  import {
    MAX_IMPORT_FILE_BYTES,
    parseAndValidateBackup,
    summarizeBackupCounts,
    validateImportFileSize,
  } from "../core/backup.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";
  import { settingsState } from "../states/settingsState.svelte.ts";

  let pendingJsonText = $state<string | null>(null);
  let pendingCounts = $state<BackupSummaryCounts | null>(null);
  let restorePinInput = $state("");
  let backupError = $state<string | null>(null);
  let backupSuccess = $state<string | null>(null);
  let isWorking = $state(false);
  let showResetConfirm = $state(false);

  const handleExport = async () => {
    backupError = null;
    backupSuccess = null;
    isWorking = true;
    try {
      const jsonText = await ledgerState.exportBackupJson();
      const blob = new Blob([jsonText], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        const stamp = new Date().toISOString().slice(0, 10);
        anchor.href = url;
        anchor.download = `money-keeper-backup-${stamp}.json`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        URL.revokeObjectURL(url);
      }
      backupSuccess = "全データの JSON バックアップをダウンロードしました。";
    } catch (err) {
      backupError =
        err instanceof Error ? err.message : "エクスポートに失敗しました。";
    } finally {
      isWorking = false;
    }
  };

  const handleFileSelect = async (event: Event) => {
    backupError = null;
    backupSuccess = null;
    pendingJsonText = null;
    pendingCounts = null;
    restorePinInput = "";

    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) {
      return;
    }

    const sizeError = validateImportFileSize(file.size, MAX_IMPORT_FILE_BYTES);
    if (sizeError) {
      backupError = sizeError;
      input.value = "";
      return;
    }

    try {
      const text = await file.text();
      const validated = parseAndValidateBackup(text);
      pendingJsonText = text;
      pendingCounts = summarizeBackupCounts(validated);
    } catch (err) {
      backupError =
        err instanceof Error
          ? err.message
          : "バックアップファイルの検証に失敗しました。";
    } finally {
      input.value = "";
    }
  };

  const confirmRestore = async () => {
    if (!pendingJsonText || isWorking) {
      return;
    }
    if (settingsState.hasPinConfigured && !restorePinInput.trim()) {
      backupError =
        "現在 PIN ロックが有効なため、復元を実行するには現在の暗証番号（PIN）を入力してください。";
      return;
    }

    isWorking = true;
    backupError = null;
    try {
      const restored = await ledgerState.restoreFromBackupJson(
        pendingJsonText,
        {
          currentPin: restorePinInput,
        },
      );
      pendingJsonText = null;
      pendingCounts = null;
      restorePinInput = "";
      backupSuccess = `バックアップをアトミック復元しました（取引 ${restored.transactions} 件 / 口座 ${restored.accounts} 件 / 生ログ ${restored.rawEvents} 件）。`;
    } catch (err) {
      backupError = err instanceof Error ? err.message : "復元に失敗しました。";
    } finally {
      isWorking = false;
    }
  };
  const confirmResetTransactions = async () => {
    if (isWorking) {
      return;
    }
    isWorking = true;
    backupError = null;
    backupSuccess = null;
    try {
      const res = await ledgerState.resetTransactionsAndRawEvents();
      showResetConfirm = false;
      backupSuccess = `ローカルの取引 ${res.deletedTransactions} 件・生ログ ${res.deletedRawEvents} 件を初期化しました（口座・カテゴリ・設定は保持されています）。`;
    } catch (err) {
      backupError =
        err instanceof Error
          ? err.message
          : "取引データの初期化に失敗しました。";
    } finally {
      isWorking = false;
    }
  };
</script>

<article class="no-margin settings-section">
  <h5>JSON バックアップと復元</h5>
  <hr class="medium" />
  <p class="small-text">
    すべての台帳データ（口座・カテゴリ・生ログ・取引・予算・カスタムページ・設定）を
    JSON で書き出し、事前検証付きのアトミック置換で復元できます（読込上限 16
    MB）。
  </p>

  {#if backupError}
    <p class="error-text" role="alert">{backupError}</p>
  {/if}
  {#if backupSuccess}
    <p class="primary-text">{backupSuccess}</p>
  {/if}

  <div class="row wrap backup-actions">
    <button
      type="button"
      class="primary"
      disabled={isWorking}
      onclick={() => void handleExport()}
    >
      <i aria-hidden="true">download</i>
      <span>JSON エクスポート</span>
    </button>

    <label class="button border">
      <i aria-hidden="true">upload</i>
      <span>JSON ファイルから復元</span>
      <input
        type="file"
        accept="application/json,.json"
        class="hidden-file-input"
        onchange={(e) => void handleFileSelect(e)}
      />
    </label>

    <button
      type="button"
      class="border error-text"
      disabled={isWorking}
      onclick={() => (showResetConfirm = !showResetConfirm)}
    >
      <i aria-hidden="true">delete_sweep</i>
      <span>取引・生ログのみ初期化</span>
    </button>
  </div>

  {#if showResetConfirm}
    <article class="error-container">
      <div class="restore-confirm">
        <div class="bold">
          取引（{ledgerState.transactions.length} 件）と生ログ（{ledgerState
            .rawEvents.length} 件）を初期化しますか？
        </div>
        <div class="small-text">
          口座・カテゴリ・予算・カスタムページ・設定・PIN
          ロックはそのまま保持されます。
        </div>
        <nav class="right-align no-margin">
          <button
            type="button"
            class="transparent link"
            disabled={isWorking}
            onclick={() => (showResetConfirm = false)}
          >
            キャンセル
          </button>
          <button
            type="button"
            class="error"
            disabled={isWorking}
            onclick={() => void confirmResetTransactions()}
          >
            <i aria-hidden="true">delete_forever</i>
            <span>取引・生ログを初期化</span>
          </button>
        </nav>
      </div>
    </article>
  {/if}

  {#if pendingCounts}
    <article class="error-container">
      <div class="restore-confirm">
        <div class="bold">
          以下のバックアップで現在の全データを置換復元しますか？
        </div>
        <div class="small-text">
          口座カテゴリ {pendingCounts.accountCategories} 件 / 口座 {pendingCounts.accounts}
          件 / カテゴリ {pendingCounts.categories} 件 / 生ログ {pendingCounts.rawEvents}
          件 / 取引 {pendingCounts.transactions} 件 / 予算 {pendingCounts.budgets}
          件 / カスタムページ {pendingCounts.customPages} 件
        </div>

        {#if settingsState.hasPinConfigured}
          <div class="field label border no-margin">
            <input
              type="password"
              id="backup-restore-pin"
              autocomplete="current-password"
              bind:value={restorePinInput}
              placeholder=" "
              disabled={isWorking}
            />
            <label
              for="backup-restore-pin"
              class:active={restorePinInput.length > 0}
            >
              復元確認のため現在の暗証番号（PIN）を入力
            </label>
          </div>
        {/if}

        <nav class="right-align no-margin">
          <button
            type="button"
            class="transparent link"
            onclick={() => {
              pendingJsonText = null;
              pendingCounts = null;
              restorePinInput = "";
              backupError = null;
            }}
          >
            キャンセル
          </button>
          <button
            type="button"
            class="error"
            disabled={isWorking ||
              (settingsState.hasPinConfigured && !restorePinInput.trim())}
            onclick={() => void confirmRestore()}
          >
            <i aria-hidden="true">restore</i>
            <span>上書き復元を実行</span>
          </button>
        </nav>
      </div>
    </article>
  {/if}
</article>

<style>
  .settings-section {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .backup-actions {
    gap: 0.75rem;
  }

  .hidden-file-input {
    display: none;
  }

  .restore-confirm {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }
</style>
