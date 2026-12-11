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
  import type {
    ConnectorImportSummary,
    ConnectorResult,
  } from "../../core/connectors/types";
  import {
    type AccountMappingDraft,
    buildAccountMappingDrafts,
    buildCategoryMappingDrafts,
    type CategoryMappingDraft,
  } from "../../core/importMapping";
  import {
    buildSourceExternalIdKey,
    type ImportReconcilePreview,
    isRawEventAlreadyImported,
  } from "../../core/reconciler";
  import type {
    AccountMappingAction,
    CategoryMappingAction,
  } from "../../core/types";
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
  let skipNonCalculationRows = $state(false);

  let isBusy = $state(false);
  let statusMessage = $state<string | null>(null);
  let errorMessage = $state<string | null>(null);
  let connectorResult = $state<ConnectorResult | null>(null);
  let alreadyImportedEventIds = $state<Set<string>>(new Set());
  let selectedEventIds = $state<Set<string>>(new Set());
  let reconcilePreview = $state<ImportReconcilePreview | null>(null);
  let isPreviewStale = $state(false);
  let accountDrafts = $state<AccountMappingDraft[]>([]);
  let categoryDrafts = $state<CategoryMappingDraft[]>([]);
  let showMappingEditor = $state(false);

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

  const unknownAccountCount = $derived(
    accountDrafts.filter((d) => !d.isKnownRule).length,
  );
  const unknownCategoryCount = $derived(
    categoryDrafts.filter((d) => !d.isKnownRule).length,
  );
  const createAccountCount = $derived(
    accountDrafts.filter((d) => d.action === "create").length,
  );
  const unlinkedAccountCount = $derived(
    accountDrafts.filter((d) => d.action === "unlinked").length,
  );
  const createCategoryCount = $derived(
    categoryDrafts.filter((d) => d.action === "custom_name").length,
  );

  const alreadyImportedCount = $derived(alreadyImportedEventIds.size);
  const newEventCount = $derived(
    connectorResult
      ? Math.max(
          0,
          connectorResult.events.length - alreadyImportedEventIds.size,
        )
      : 0,
  );

  const selectedEvents = $derived(
    connectorResult
      ? connectorResult.events.filter((ev) => selectedEventIds.has(ev.id))
      : [],
  );

  /** 明示操作時・パース直後のみ名寄せプレビューを再計算する（リアクティブ同期再計算を避けてフリーズを防止） */
  const refreshReconcilePreview = (
    targetEvents: readonly NonNullable<
      typeof connectorResult
    >["events"][number][],
  ) => {
    if (targetEvents.length === 0) {
      reconcilePreview = null;
      isPreviewStale = false;
      return;
    }
    reconcilePreview = ledgerState.previewImport(targetEvents, {
      defaultAccountId: defaultAccountId || undefined,
    });
    isPreviewStale = false;
  };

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

    // 台帳の既取り込み済み [source, externalId] / rawEventId と照合し、新規差分のみを初期選択にする
    const activeKeys = ledgerState.getActiveImportedRawEventKeys();
    const seenBatchSourceExtKeys = new Set<string>();
    const importedIds = new Set<string>();
    const initialSelectedIds = new Set<string>();
    const newEvents: typeof result.events = [];

    for (const ev of result.events) {
      const sourceExtKey = buildSourceExternalIdKey(ev.source, ev.externalId);
      const isDuplicateInLedger = isRawEventAlreadyImported(ev, activeKeys);
      const isDuplicateInBatch =
        sourceExtKey !== null && seenBatchSourceExtKeys.has(sourceExtKey);
      if (isDuplicateInLedger || isDuplicateInBatch) {
        importedIds.add(ev.id);
      } else {
        if (sourceExtKey !== null) {
          seenBatchSourceExtKeys.add(sourceExtKey);
        }
        initialSelectedIds.add(ev.id);
        newEvents.push(ev);
      }
    }

    connectorResult = result;
    alreadyImportedEventIds = importedIds;
    selectedEventIds = initialSelectedIds;

    if (newEvents.length === 0) {
      accountDrafts = [];
      categoryDrafts = [];
      showMappingEditor = false;
      reconcilePreview = null;
      isPreviewStale = false;
      statusMessage = `全 ${result.events.length} 件中、新規 0 件・取り込み済みスキップ ${importedIds.size} 件です。すべての明細が既に取り込み済みのため、追加取り込みは不要です。`;
      return;
    }

    const nextAccountDrafts = buildAccountMappingDrafts(
      newEvents,
      ledgerState.accounts,
      ledgerState.importMappingRules,
    );
    const nextCategoryDrafts = buildCategoryMappingDrafts(
      newEvents,
      ledgerState.categories,
      ledgerState.importMappingRules,
    );
    accountDrafts = nextAccountDrafts;
    categoryDrafts = nextCategoryDrafts;

    refreshReconcilePreview(newEvents);

    const unknownCount =
      nextAccountDrafts.filter((d) => !d.isKnownRule).length +
      nextCategoryDrafts.filter((d) => !d.isKnownRule).length;
    showMappingEditor = unknownCount > 0;

    statusMessage =
      unknownCount > 0
        ? `全 ${result.events.length} 件中、新規 ${newEvents.length} 件・取り込み済みスキップ ${importedIds.size} 件を検出しました。未知の口座・カテゴリ（${unknownCount} 件）の割り当てを確認して取り込みを実行してください。`
        : `全 ${result.events.length} 件中、新規 ${newEvents.length} 件・取り込み済みスキップ ${importedIds.size} 件を検出しました。保存済みマッピングルールを自動適用しています。`;
  };

  const updateAccountDraftAction = (
    index: number,
    action: AccountMappingAction,
  ) => {
    const current = accountDrafts[index];
    if (!current) {
      return;
    }
    const nextTargetId =
      action === "merge"
        ? (current.targetId ?? ledgerState.accounts[0]?.id ?? null)
        : null;
    accountDrafts = accountDrafts.map((d, i) =>
      i === index ? { ...d, action, targetId: nextTargetId } : d,
    );
  };

  const updateAccountDraftCategory = (index: number, categoryId: string) => {
    const cat = ledgerState.getAccountCategory(categoryId);
    accountDrafts = accountDrafts.map((d, i) =>
      i === index
        ? {
            ...d,
            accountCategoryId: categoryId,
            icon: cat?.icon || d.icon,
          }
        : d,
    );
  };

  const updateAccountDraftTarget = (index: number, targetId: string) => {
    accountDrafts = accountDrafts.map((d, i) =>
      i === index ? { ...d, targetId: targetId || null } : d,
    );
  };

  const updateCategoryDraftAction = (
    index: number,
    action: CategoryMappingAction,
  ) => {
    const current = categoryDrafts[index];
    if (!current) {
      return;
    }
    const candidates = ledgerState.categories.filter(
      (c) => c.kind === current.categoryKind && !c.archived,
    );
    const nextTargetId =
      action === "merge"
        ? (current.targetId ?? candidates[0]?.id ?? null)
        : null;
    categoryDrafts = categoryDrafts.map((d, i) =>
      i === index ? { ...d, action, targetId: nextTargetId } : d,
    );
  };

  const updateCategoryDraftTarget = (index: number, targetId: string) => {
    categoryDrafts = categoryDrafts.map((d, i) =>
      i === index ? { ...d, targetId: targetId || null } : d,
    );
  };

  const updateCategoryDraftCustomName = (index: number, customName: string) => {
    categoryDrafts = categoryDrafts.map((d, i) =>
      i === index ? { ...d, customCategoryName: customName } : d,
    );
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
    if (alreadyImportedEventIds.has(id)) {
      return;
    }
    const next = new Set(selectedEventIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    selectedEventIds = next;
    isPreviewStale = true;
  };

  const handleCommit = async () => {
    if (!connectorResult || selectedEvents.length === 0 || isBusy) {
      return;
    }
    isBusy = true;
    errorMessage = null;
    try {
      const summary = await ledgerState.commitMappedConnectorResult(
        connectorResult,
        {
          accountDrafts,
          categoryDrafts,
          defaultAccountId: defaultAccountId || null,
          selectedEventIds,
        },
      );
      const autoNotes: string[] = [];
      if (summary.createdAccountNames.length > 0) {
        autoNotes.push(`口座追加 ${summary.createdAccountNames.length} 件`);
      }
      if (summary.createdCategoryNames.length > 0) {
        autoNotes.push(
          `カテゴリ追加 ${summary.createdCategoryNames.length} 件`,
        );
      }
      const totalSkipped =
        alreadyImportedEventIds.size + summary.duplicateSkippedCount;
      statusMessage = `取り込み完了: 新規取引 ${summary.createdTransactionCount} 件 / 既存統合 ${summary.updatedTransactionCount} 件 / 取り込み済みスキップ ${totalSkipped} 件${autoNotes.length > 0 ? `（${autoNotes.join("・")}）` : ""}`;
      connectorResult = null;
      alreadyImportedEventIds = new Set();
      selectedEventIds = new Set();
      reconcilePreview = null;
      isPreviewStale = false;
      accountDrafts = [];
      categoryDrafts = [];
      showMappingEditor = false;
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
    UTF-8 / Shift_JIS
    自動判別で読み込み、口座・カテゴリマッピング、振替・デビット連鎖の自動統合、および固有
    ID による重複排除を行います。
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
      <div class="folder-sync-row">
        <div class="folder-sync-desc">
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
        <div class="folder-sync-actions">
          {#if linkedDirectory}
            <button
              type="button"
              class="primary small"
              disabled={isBusy}
              onclick={() => void handleSyncLinkedDirectory()}
            >
              <i aria-hidden="true">sync</i>
              <span>フォルダを差分同期</span>
            </button>
            <button
              type="button"
              class="border small"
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
              class="border small"
              disabled={isBusy}
              onclick={() => void handleLinkDirectory()}
            >
              <i aria-hidden="true">create_new_folder</i>
              <span>CSV フォルダを連携</span>
            </button>
          {/if}
        </div>
      </div>
    </div>
  {/if}

  <div class="row wrap option-row">
    <label class="switch">
      <input type="checkbox" bind:checked={skipNonCalculationRows} />
      <span>計算対象外の行（振替除く）をスキップ</span>
    </label>
  </div>

  {#if connectorResult}
    <div class="preview-box">
      <div class="row wrap preview-chips">
        <span class="chip small fill">
          全 {connectorResult.events.length} 件
        </span>
        <span class="chip small primary">
          新規: {newEventCount} 件
        </span>
        <span class="chip small">
          取り込み済みスキップ: {alreadyImportedCount} 件
        </span>
        {#if reconcilePreview}
          <span class="chip small">
            新規取引見込: {reconcilePreview.transactionsToCreate.length} 件
          </span>
          <span class="chip small">
            既存統合見込: {reconcilePreview.transactionsToUpdate.length} 件
          </span>
        {/if}
        {#if isPreviewStale && selectedEvents.length > 0}
          <button
            type="button"
            class="border small"
            onclick={() => refreshReconcilePreview(selectedEvents)}
          >
            <i aria-hidden="true">refresh</i>
            <span>名寄せ見込を再計算</span>
          </button>
        {/if}
        {#if connectorResult.discarded.length > 0}
          <span class="chip small">
            破棄: {connectorResult.discarded.length} 件
          </span>
        {/if}
      </div>

      {#if accountDrafts.length > 0 || categoryDrafts.length > 0}
        <div class="mapping-card">
          <div class="row wrap mapping-header">
            <div class="max">
              <div class="bold">
                口座・カテゴリマッピング（設定は自動記憶されます）
              </div>
              <div class="small-text">
                口座 {accountDrafts.length} 件（新規 {createAccountCount}・口座なし
                {unlinkedAccountCount}） ／ カテゴリ {categoryDrafts.length} 件（新規
                {createCategoryCount}）
                {#if unknownAccountCount + unknownCategoryCount > 0}
                  ・<strong
                    >未登録 {unknownAccountCount + unknownCategoryCount} 件</strong
                  >
                {:else}
                  ・すべて保存済みルールで解決済み
                {/if}
              </div>
            </div>
            <button
              type="button"
              class="border small"
              onclick={() => (showMappingEditor = !showMappingEditor)}
            >
              <i aria-hidden="true">
                {showMappingEditor ? "expand_less" : "tune"}
              </i>
              <span>
                {showMappingEditor ? "マッピングを閉じる" : "割り当てを見直す"}
              </span>
            </button>
          </div>

          {#if showMappingEditor}
            {#if accountDrafts.length > 0}
              <div class="mapping-group">
                <div class="bold small-text">
                  保有金融機関の割り当て（{accountDrafts.length} 件）
                </div>
                <div class="border mapping-list" role="list">
                  {#each accountDrafts as draft, idx (`acc:${draft.sourceKey}`)}
                    <div class="mapping-row" role="listitem">
                      <div class="mapping-source">
                        <div class="bold">{draft.sourceKey}</div>
                        <div class="small-text">
                          {draft.count} 件
                          {#if !draft.isKnownRule}
                            <span class="chip tiny primary">新規</span>
                          {:else}
                            <span class="chip tiny">記憶済み</span>
                          {/if}
                        </div>
                      </div>
                      <div class="mapping-controls">
                        <div class="field border suffix small no-margin">
                          <select
                            aria-label={`${draft.sourceKey} の割り当て方法`}
                            value={draft.action}
                            onchange={(e) =>
                              updateAccountDraftAction(
                                idx,
                                e.currentTarget.value as AccountMappingAction,
                              )}
                          >
                            <option value="create">新規口座として作成</option>
                            <option
                              value="merge"
                              disabled={ledgerState.accounts.length === 0}
                            >
                              既存口座へマージ
                            </option>
                            <option value="unlinked">
                              口座に紐付けない（口座なし）
                            </option>
                          </select>
                          <i aria-hidden="true">arrow_drop_down</i>
                        </div>

                        {#if draft.action === "create"}
                          <div class="field border suffix small no-margin">
                            <select
                              aria-label={`${draft.sourceKey} の口座カテゴリ`}
                              value={draft.accountCategoryId}
                              onchange={(e) =>
                                updateAccountDraftCategory(
                                  idx,
                                  e.currentTarget.value,
                                )}
                            >
                              {#each ledgerState.sortedAccountCategories as accCat (accCat.id)}
                                <option value={accCat.id}>
                                  {accCat.name}
                                </option>
                              {/each}
                            </select>
                            <i aria-hidden="true">arrow_drop_down</i>
                          </div>
                        {:else if draft.action === "merge"}
                          <div class="field border suffix small no-margin">
                            <select
                              aria-label={`${draft.sourceKey} のマージ先口座`}
                              value={draft.targetId ?? ""}
                              onchange={(e) =>
                                updateAccountDraftTarget(
                                  idx,
                                  e.currentTarget.value,
                                )}
                            >
                              {#each ledgerState.accounts as acc (acc.id)}
                                <option value={acc.id}>{acc.name}</option>
                              {/each}
                            </select>
                            <i aria-hidden="true">arrow_drop_down</i>
                          </div>
                        {/if}
                      </div>
                    </div>
                  {/each}
                </div>
              </div>
            {/if}

            {#if categoryDrafts.length > 0}
              <div class="mapping-group">
                <div class="bold small-text">
                  大項目 ＞ 中項目の割り当て（{categoryDrafts.length} 件）
                </div>
                <div class="border mapping-list" role="list">
                  {#each categoryDrafts as draft, idx (`cat:${draft.categoryKind}:${draft.sourceKey}`)}
                    {@const mergeCandidates =
                      ledgerState.getOrderedCategoriesByKind(
                        draft.categoryKind,
                      )}
                    <div class="mapping-row" role="listitem">
                      <div class="mapping-source">
                        <div class="bold">
                          {draft.sourceKey}
                          <span class="chip tiny">
                            {draft.categoryKind === "expense" ? "支出" : "収入"}
                          </span>
                        </div>
                        <div class="small-text">
                          {draft.count} 件
                          {#if !draft.isKnownRule}
                            <span class="chip tiny primary">新規</span>
                          {:else}
                            <span class="chip tiny">記憶済み</span>
                          {/if}
                        </div>
                      </div>
                      <div class="mapping-controls">
                        <div class="field border suffix small no-margin">
                          <select
                            aria-label={`${draft.sourceKey} の割り当て方法`}
                            value={draft.action}
                            onchange={(e) =>
                              updateCategoryDraftAction(
                                idx,
                                e.currentTarget.value as CategoryMappingAction,
                              )}
                          >
                            <option value="custom_name">
                              文字列でカテゴリ名を指定（同名自動合流）
                            </option>
                            <option
                              value="merge"
                              disabled={mergeCandidates.length === 0}
                            >
                              既存カテゴリを選択
                            </option>
                            <option value="uncategorized">
                              未分類として取り込む
                            </option>
                          </select>
                          <i aria-hidden="true">arrow_drop_down</i>
                        </div>

                        {#if draft.action === "merge"}
                          <div class="field border suffix small no-margin">
                            <select
                              aria-label={`${draft.sourceKey} のマージ先カテゴリ`}
                              value={draft.targetId ?? ""}
                              onchange={(e) =>
                                updateCategoryDraftTarget(
                                  idx,
                                  e.currentTarget.value,
                                )}
                            >
                              {#each mergeCandidates as item (item.category.id)}
                                <option value={item.category.id}>
                                  {item.depth === 1
                                    ? `　└ ${item.label}`
                                    : item.label}
                                </option>
                              {/each}
                            </select>
                            <i aria-hidden="true">arrow_drop_down</i>
                          </div>
                        {:else if draft.action === "custom_name"}
                          <div class="field border small no-margin">
                            <input
                              type="text"
                              aria-label={`${draft.sourceKey} の指定カテゴリ名`}
                              placeholder="例: 給与 または 食費 / 外食"
                              value={draft.customCategoryName}
                              oninput={(e) =>
                                updateCategoryDraftCustomName(
                                  idx,
                                  e.currentTarget.value,
                                )}
                            />
                          </div>
                        {/if}
                      </div>
                    </div>
                  {/each}
                </div>
              </div>
            {/if}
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
            {@const isAlreadyImported = alreadyImportedEventIds.has(ev.id)}
            <li
              class="row preview-row"
              class:already-imported={isAlreadyImported}
            >
              <label class="checkbox">
                <input
                  type="checkbox"
                  checked={selectedEventIds.has(ev.id)}
                  disabled={isAlreadyImported}
                  onchange={() => toggleEvent(ev.id)}
                />
                <span></span>
              </label>
              <div class="max preview-meta">
                <div class="bold">
                  {ev.occurredDate} ・ {ev.payee || "（内容なし）"}
                  {#if isAlreadyImported}
                    <span class="chip tiny">取込済</span>
                  {/if}
                </div>
                <div class="small-text">
                  {typeof ev.payload.accountNameHint === "string"
                    ? `${ev.payload.accountNameHint} / `
                    : ""}{typeof ev.payload.categoryHint === "string"
                    ? `[${ev.payload.categoryHint}] `
                    : ""}{ev.description && ev.description !== ev.payee
                    ? ev.description
                    : ""}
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
            ※ 先頭 100 件をプレビュー表示中（全 {connectorResult.events.length} 件中、新規選択
            {selectedEvents.length} 件が取り込み対象です）。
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
                : selectedEvents.length === 0
                  ? "新規取り込み対象はありません"
                  : `選択した新規 ${selectedEvents.length} 件を取り込む`}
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

  .folder-sync-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
  }

  .folder-sync-desc {
    flex: 1 1 14rem;
    min-inline-size: 0;
  }

  .folder-sync-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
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

  .mapping-card {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding: 0.75rem 0.9rem;
    border-radius: 0.75rem;
    background-color: var(--surface-container-low);
  }

  .mapping-header {
    gap: 0.5rem;
    align-items: center;
  }

  .mapping-group {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .mapping-list {
    max-block-size: 22rem;
    overflow-y: auto;
    border-radius: 0.75rem;
    background-color: var(--surface);
  }

  .mapping-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.6rem;
    padding: 0.65rem 0.75rem;
    block-size: auto;
    min-block-size: 0;
    border-bottom: 1px solid var(--outline-variant);
  }

  .mapping-row:last-child {
    border-bottom: none;
  }

  .mapping-source {
    flex: 1 1 11rem;
    min-inline-size: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .mapping-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    flex: 1 1 16rem;
    justify-content: flex-end;
    min-inline-size: 0;
  }

  .mapping-controls .field {
    min-inline-size: 0;
    flex: 1 1 10rem;
  }

  @media (max-width: 600px) {
    .mapping-row {
      flex-direction: column;
      align-items: stretch;
    }

    .mapping-source {
      flex: 0 0 auto;
      inline-size: 100%;
    }

    .mapping-controls {
      flex: 0 0 auto;
      flex-direction: column;
      inline-size: 100%;
    }

    .mapping-controls .field {
      flex: 0 0 auto;
      inline-size: 100%;
    }
  }

  .chip.tiny {
    block-size: 1.25rem;
    padding: 0 0.4rem;
    font-size: 0.7rem;
    margin-inline-start: 0.25rem;
  }

  .preview-list {
    max-block-size: 20rem;
    overflow-y: auto;
  }

  .preview-row {
    gap: 0.65rem;
  }

  .preview-row.already-imported {
    opacity: 0.6;
  }

  .preview-meta {
    min-inline-size: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }
</style>
