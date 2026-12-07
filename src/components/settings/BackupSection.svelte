<script lang="ts">
  import {
    type BackupSummaryCounts,
    parseAndValidateBackup,
    summarizeBackupCounts,
  } from "../../core/backup";
  import { ledgerState } from "../../states/ledgerState.svelte";

  let pendingJsonText = $state<string | null>(null);
  let pendingCounts = $state<BackupSummaryCounts | null>(null);
  let backupError = $state<string | null>(null);
  let backupSuccess = $state<string | null>(null);
  let isWorking = $state(false);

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

    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) {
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
    isWorking = true;
    backupError = null;
    try {
      const restored = await ledgerState.restoreFromBackupJson(pendingJsonText);
      pendingJsonText = null;
      pendingCounts = null;
      backupSuccess = `バックアップをアトミック復元しました（取引 ${restored.transactions} 件 / 口座 ${restored.accounts} 件 / 生ログ ${restored.rawEvents} 件）。`;
    } catch (err) {
      backupError = err instanceof Error ? err.message : "復元に失敗しました。";
    } finally {
      isWorking = false;
    }
  };
</script>

<article class="no-margin settings-section">
  <h5 class="no-margin">JSON バックアップと復元</h5>
  <hr class="medium" />
  <p class="no-margin small-text">
    すべての台帳データ（口座・カテゴリ・生ログ・取引・予算・ウィジェット・カスタムページ・設定）を
    JSON で書き出し、事前検証付きのアトミック置換で復元できます。
  </p>

  {#if backupError}
    <p class="error-text no-margin" role="alert">{backupError}</p>
  {/if}
  {#if backupSuccess}
    <p class="primary-text no-margin">{backupSuccess}</p>
  {/if}

  <div class="row wrap no-margin backup-actions">
    <button
      type="button"
      class="primary"
      disabled={isWorking}
      onclick={() => void handleExport()}
    >
      <i>download</i>
      <span>JSON エクスポート</span>
    </button>

    <label class="button border">
      <i>upload</i>
      <span>JSON ファイルから復元</span>
      <input
        type="file"
        accept="application/json,.json"
        class="hidden-file-input"
        onchange={(e) => void handleFileSelect(e)}
      />
    </label>
  </div>

  {#if pendingCounts}
    <article class="error-container no-margin">
      <div class="restore-confirm">
        <div class="bold">
          以下のバックアップで現在の全データを置換復元しますか？
        </div>
        <div class="small-text">
          口座 {pendingCounts.accounts} 件 / カテゴリ {pendingCounts.categories} 件
          / 生ログ {pendingCounts.rawEvents} 件 / 取引 {pendingCounts.transactions}
          件 / 予算 {pendingCounts.budgets} 件 / ウィジェット {pendingCounts.dashboardWidgets}
          件 / カスタムページ {pendingCounts.customPages} 件
        </div>
        <nav class="right-align no-margin">
          <button
            type="button"
            class="transparent link"
            onclick={() => {
              pendingJsonText = null;
              pendingCounts = null;
            }}
          >
            キャンセル
          </button>
          <button
            type="button"
            class="error"
            disabled={isWorking}
            onclick={() => void confirmRestore()}
          >
            <i>restore</i>
            <span>上書き復元を実行</span>
          </button>
        </nav>
      </div>
    </article>
  {/if}
</article>

<style lang="scss">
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
