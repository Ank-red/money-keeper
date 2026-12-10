<script lang="ts">
  import { onMount } from "svelte";
  import {
    MAX_IMPORT_FILE_BYTES,
    validateImportFileSize,
  } from "../../core/backup";
  import {
    clearDirectoryHandle,
    isFolderSyncSupported,
    loadDirectoryHandle,
    pickAndSaveSyncDirectory,
    scanDirectoryCsvFiles,
    type SyncDirectoryHandle,
  } from "../../core/connectors/folderSync";
  import { moneyForwardCsvConnector } from "../../core/connectors/moneyForwardCsv";
  import {
    type ConnectorImportSummary,
    type ConnectorResult,
    filterMissingSuggestedAccounts,
    filterMissingSuggestedCategories,
  } from "../../core/connectors/types";
  import { ledgerState } from "../../states/ledgerState.svelte";

  interface Props {
    defaultAccountId?: string;
    onImported?: (summary: ConnectorImportSummary) => void;
  }

  let { defaultAccountId = "", onImported }: Props = $props();

  const FOLDER_HANDLE_KEY = "moneyforward-csv";

  let folderSyncSupported = $state(false);
  let linkedDirectory = $state<SyncDirectoryHandle | null>(null);
  let isDragging = $state(false);
  let autoCreateMissing = $state(true);
  let skipNonCalculationRows = $state(false);

  let isBusy = $state(false);
  let statusMessage = $state<string | null>(null);
  let errorMessage = $state<string | null>(null);
  let connectorResult = $state<ConnectorResult | null>(null);
  let selectedEventIds = $state<Set<string>>(new Set());

  onMount(() => {
    folderSyncSupported = isFolderSyncSupported();
    if (folderSyncSupported) {
      void loadDirectoryHandle(FOLDER_HANDLE_KEY)
        .then((handle) => {
          linkedDirectory = handle;
        })
        .catch(() => {
          linkedDirectory = null;
        });
    }
  });

  const missingAccounts = $derived(
    connectorResult
      ? filterMissingSuggestedAccounts(
          connectorResult.suggestedAccounts,
          ledgerState.accounts,
        )
      : [],
  );

  const missingCategories = $derived(
    connectorResult
      ? filterMissingSuggestedCategories(
          connectorResult.suggestedCategories,
          ledgerState.categories,
        )
      : [],
  );

  const selectedEvents = $derived(
    connectorResult
      ? connectorResult.events.filter((ev) => selectedEventIds.has(ev.id))
      : [],
  );

  const reconcilePreview = $derived(
    selectedEvents.length > 0
      ? ledgerState.previewImport(selectedEvents, {
          defaultAccountId: defaultAccountId || undefined,
        })
      : null,
  );

  const parseFileBuffers = async (
    entries: Array<{ fileName: string; buffer: ArrayBuffer }>,
  ) => {
    if (entries.length === 0) {
      errorMessage = "読み込み可能な CSV ファイルがありませんでした。";
      return;
    }
    const result = await moneyForwardCsvConnector.parse(entries, {
      defaultAccountId: defaultAccountId || undefined,
      existingAccounts: ledgerState.accounts,
      skipNonCalculationRows,
    });
    connectorResult = result;
    selectedEventIds = new Set(result.events.map((ev) => ev.id));
    statusMessage = `${entries.length} 件の CSV から ${result.events.length} 件の明細を抽出しました。内容を確認して取り込みを実行してください。`;
  };

  const loadFiles = async (fileList: File[]) => {
    errorMessage = null;
    statusMessage = null;
    const csvFiles = fileList.filter((f) =>
      f.name.toLowerCase().endsWith(".csv"),
    );
    if (csvFiles.length === 0) {
      errorMessage = "拡張子が .csv のファイルを選択してください。";
      return;
    }
    let totalBytes = 0;
    for (const file of csvFiles) {
      const err = validateImportFileSize(file.size, MAX_IMPORT_FILE_BYTES);
      if (err) {
        errorMessage = `${file.name}: ${err}`;
        return;
      }
      totalBytes += file.size;
    }
    const totalErr = validateImportFileSize(totalBytes, MAX_IMPORT_FILE_BYTES);
    if (totalErr) {
      errorMessage = `選択ファイルの合計サイズが上限を超えています（${totalErr}）。`;
      return;
    }

    isBusy = true;
    try {
      const entries = await Promise.all(
        csvFiles.map(async (file) => ({
          fileName: file.name,
          buffer: await file.arrayBuffer(),
        })),
      );
      await parseFileBuffers(entries);
    } catch (err) {
      errorMessage =
        err instanceof Error
          ? err.message
          : "CSV ファイルの読み込みに失敗しました。";
    } finally {
      isBusy = false;
    }
  };

  const handleFileInput = async (event: Event) => {
    const input = event.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    if (files.length > 0) {
      await loadFiles(files);
    }
    input.value = "";
  };

  const handleDrop = async (event: DragEvent) => {
    event.preventDefault();
    isDragging = false;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) {
      await loadFiles(files);
    }
  };

  const handleLinkDirectory = async () => {
    errorMessage = null;
    statusMessage = null;
    isBusy = true;
    try {
      const handle = await pickAndSaveSyncDirectory(FOLDER_HANDLE_KEY);
      linkedDirectory = handle;
      statusMessage = `同期フォルダ「${handle.name}」を登録しました。ワンクリック同期ボタンで CSV を読み込めます。`;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      errorMessage =
        err instanceof Error ? err.message : "フォルダの選択に失敗しました。";
    } finally {
      isBusy = false;
    }
  };

  const handleSyncLinkedDirectory = async () => {
    if (!linkedDirectory) {
      return;
    }
    errorMessage = null;
    statusMessage = null;
    isBusy = true;
    try {
      const scanned = await scanDirectoryCsvFiles(linkedDirectory);
      if (scanned.files.length === 0) {
        statusMessage = `フォルダ「${linkedDirectory.name}」内に .csv ファイルは見つかりませんでした。`;
        return;
      }
      await parseFileBuffers(
        scanned.files.map((f) => ({ fileName: f.fileName, buffer: f.buffer })),
      );
      if (scanned.warnings.length > 0 && connectorResult) {
        connectorResult = {
          ...connectorResult,
          warnings: [...connectorResult.warnings, ...scanned.warnings],
        };
      }
    } catch (err) {
      errorMessage =
        err instanceof Error
          ? err.message
          : "フォルダ同期の走査に失敗しました。";
    } finally {
      isBusy = false;
    }
  };

  const handleUnlinkDirectory = async () => {
    await clearDirectoryHandle(FOLDER_HANDLE_KEY);
    linkedDirectory = null;
    statusMessage = "同期フォルダの連携を解除しました。";
  };

  const toggleEvent = (id: string) => {
    const next = new Set(selectedEventIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    selectedEventIds = next;
  };

  const handleCommit = async () => {
    if (!connectorResult || selectedEvents.length === 0 || isBusy) {
      return;
    }
    isBusy = true;
    errorMessage = null;
    try {
      const summary = await ledgerState.commitConnectorResult(connectorResult, {
        defaultAccountId: defaultAccountId || undefined,
        autoCreateMissing,
        selectedEventIds,
      });
      const autoNotes: string[] = [];
      if (summary.createdAccountNames.length > 0) {
        autoNotes.push(`口座追加 ${summary.createdAccountNames.length} 件`);
      }
      if (summary.createdCategoryNames.length > 0) {
        autoNotes.push(
          `カテゴリ追加 ${summary.createdCategoryNames.length} 件`,
        );
      }
      statusMessage = `取り込み完了: 新規取引 ${summary.createdTransactionCount} 件 / 既存統合 ${summary.updatedTransactionCount} 件 / 重複スキップ ${summary.duplicateSkippedCount} 件${autoNotes.length > 0 ? `（${autoNotes.join("・")}）` : ""}`;
      connectorResult = null;
      selectedEventIds = new Set();
      onImported?.(summary);
    } catch (err) {
      errorMessage =
        err instanceof Error ? err.message : "取り込みの保存に失敗しました。";
    } finally {
      isBusy = false;
    }
  };
</script>

<article class="no-margin border mf-panel">
  <h5>MoneyForward ME CSV 取り込み</h5>
  <p class="small-text">
    標準 10
    列（計算対象・日付・内容・金額・保有金融機関・大項目・中項目・メモ・振替・ID）を
    UTF-8 / Shift_JIS 自動判別で読み込み、固有 ID
    による冪等な重複排除と未登録口座・カテゴリの自動補完を行います。
  </p>

  {#if errorMessage}
    <article class="error-container no-margin" role="alert">
      <p>{errorMessage}</p>
    </article>
  {/if}

  {#if statusMessage}
    <article class="secondary-container no-margin">
      <p class="no-margin">{statusMessage}</p>
    </article>
  {/if}

  <div
    class="drop-zone"
    class:dragging={isDragging}
    role="region"
    aria-label="MoneyForward CSV ドロップ領域"
    ondragover={(e) => {
      e.preventDefault();
      isDragging = true;
    }}
    ondragleave={() => (isDragging = false)}
    ondrop={(e) => void handleDrop(e)}
  >
    <i class="large" aria-hidden="true">upload_file</i>
    <div class="bold">CSV ファイルをここにドラッグ＆ドロップ（複数可）</div>
    <label class="button primary">
      <i aria-hidden="true">folder_open</i>
      <span>CSV ファイルを選択</span>
      <input
        type="file"
        accept=".csv,text/csv"
        multiple
        class="hidden-input"
        disabled={isBusy}
        onchange={(e) => void handleFileInput(e)}
      />
    </label>
  </div>

  {#if folderSyncSupported}
    <div class="folder-sync-box">
      <div class="row wrap">
        <div class="max">
          <div class="bold">ローカルフォルダ直接同期（Chromium 対応）</div>
          <div class="small-text">
            {#if linkedDirectory}
              連携中フォルダ: <strong>{linkedDirectory.name}</strong>
            {:else}
              CSV
              保存先フォルダを登録すると、次回からワンクリックで差分同期できます。
            {/if}
          </div>
        </div>
        {#if linkedDirectory}
          <button
            type="button"
            class="primary"
            disabled={isBusy}
            onclick={() => void handleSyncLinkedDirectory()}
          >
            <i aria-hidden="true">sync</i>
            <span>フォルダを差分同期</span>
          </button>
          <button
            type="button"
            class="border"
            disabled={isBusy}
            onclick={() => void handleLinkDirectory()}
          >
            <i aria-hidden="true">drive_folder_upload</i>
            <span>変更</span>
          </button>
          <button
            type="button"
            class="transparent small"
            disabled={isBusy}
            onclick={() => void handleUnlinkDirectory()}
          >
            解除
          </button>
        {:else}
          <button
            type="button"
            class="border"
            disabled={isBusy}
            onclick={() => void handleLinkDirectory()}
          >
            <i aria-hidden="true">create_new_folder</i>
            <span>CSV フォルダを連携</span>
          </button>
        {/if}
      </div>
    </div>
  {/if}

  <div class="row wrap option-row">
    <label class="switch">
      <input type="checkbox" bind:checked={autoCreateMissing} />
      <span>未登録の口座・カテゴリを自動補完する</span>
    </label>
    <label class="switch">
      <input type="checkbox" bind:checked={skipNonCalculationRows} />
      <span>計算対象外の行（振替除く）をスキップ</span>
    </label>
  </div>

  {#if connectorResult}
    <div class="preview-box">
      <div class="row wrap preview-chips">
        <span class="chip small fill">
          抽出: {connectorResult.events.length} 件
        </span>
        {#if reconcilePreview}
          <span class="chip small">
            新規取引: {reconcilePreview.transactionsToCreate.length} 件
          </span>
          <span class="chip small">
            既存統合: {reconcilePreview.transactionsToUpdate.length} 件
          </span>
          <span class="chip small">
            重複スキップ: {reconcilePreview.skippedAlreadyImportedCount} 件
          </span>
        {/if}
        {#if connectorResult.discarded.length > 0}
          <span class="chip small">
            破棄: {connectorResult.discarded.length} 件
          </span>
        {/if}
      </div>

      {#if autoCreateMissing && (missingAccounts.length > 0 || missingCategories.length > 0)}
        <div class="auto-create-notice small-text">
          {#if missingAccounts.length > 0}
            <div>
              <strong>自動追加される口座:</strong>
              {missingAccounts.map((a) => a.name).join(" / ")}
            </div>
          {/if}
          {#if missingCategories.length > 0}
            <div>
              <strong>自動追加されるカテゴリ:</strong>
              {missingCategories.map((c) => c.name).join(" / ")}
            </div>
          {/if}
        </div>
      {/if}

      {#if connectorResult.warnings.length > 0}
        <div class="error-text small-text">
          {#each connectorResult.warnings as warn, idx (idx)}
            <div>⚠ {warn}</div>
          {/each}
        </div>
      {/if}

      {#if connectorResult.events.length > 0}
        <ul class="list border preview-list">
          {#each connectorResult.events.slice(0, 100) as ev (ev.id)}
            <li class="row preview-row">
              <label class="checkbox">
                <input
                  type="checkbox"
                  checked={selectedEventIds.has(ev.id)}
                  onchange={() => toggleEvent(ev.id)}
                />
                <span></span>
              </label>
              <div class="max preview-meta">
                <div class="bold">
                  {ev.occurredDate} ・ {ev.payee || "（内容なし）"}
                </div>
                <div class="small-text">
                  {typeof ev.payload.accountNameHint === "string"
                    ? `${ev.payload.accountNameHint} / `
                    : ""}{typeof ev.payload.categoryHint === "string"
                    ? `[${ev.payload.categoryHint}] `
                    : ""}{ev.description}
                </div>
              </div>
              <span
                class="bold"
                class:error-text={ev.amount < 0}
                class:primary-text={ev.amount >= 0}
              >
                {ev.amount >= 0 ? "+" : "-"}¥{Math.abs(
                  ev.amount,
                ).toLocaleString()}
              </span>
            </li>
          {/each}
        </ul>
        {#if connectorResult.events.length > 100}
          <p class="small-text no-margin">
            ※ 先頭 100 件をプレビュー表示中（全 {connectorResult.events.length} 件が取り込み対象です）。
          </p>
        {/if}

        <nav class="right-align">
          <button
            type="button"
            class="primary"
            disabled={selectedEvents.length === 0 || isBusy}
            onclick={() => void handleCommit()}
          >
            <i aria-hidden="true">download_done</i>
            <span>
              {isBusy
                ? "取り込み中..."
                : `選択した ${selectedEvents.length} 件を取り込む`}
            </span>
          </button>
        </nav>
      {/if}
    </div>
  {/if}
</article>

<style lang="scss">
  .mf-panel {
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
  }

  .drop-zone {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.6rem;
    padding: 1.5rem 1rem;
    border: 2px dashed var(--outline-variant);
    border-radius: 0.875rem;
    background-color: var(--surface-container-low);
    text-align: center;
    transition:
      border-color 0.15s ease,
      background-color 0.15s ease;
  }

  .drop-zone.dragging {
    border-color: var(--primary);
    background-color: var(--primary-container);
  }

  .hidden-input {
    display: none;
  }

  .folder-sync-box {
    padding: 0.75rem 1rem;
    border-radius: 0.75rem;
    background-color: var(--surface-container-low);
  }

  .option-row {
    gap: 1rem;
  }

  .preview-box {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .preview-chips {
    gap: 0.4rem;
  }

  .auto-create-notice {
    padding: 0.6rem 0.75rem;
    border-radius: 0.5rem;
    background-color: var(--surface-container-low);
  }

  .preview-list {
    max-block-size: 20rem;
    overflow-y: auto;
  }

  .preview-row {
    gap: 0.65rem;
  }

  .preview-meta {
    min-inline-size: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }
</style>
