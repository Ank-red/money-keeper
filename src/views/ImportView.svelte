<script lang="ts">
  import FelicaWebUsbPanel from "../components/connectors/FelicaWebUsbPanel.svelte";
  import MoneyForwardCsvPanel from "../components/connectors/MoneyForwardCsvPanel.svelte";
  import OcrReceiptPanel from "../components/connectors/OcrReceiptPanel.svelte";
  import OctopusEnergyPanel from "../components/connectors/OctopusEnergyPanel.svelte";
  import {
    MAX_IMPORT_FILE_BYTES,
    validateImportFileSize,
  } from "../core/backup";
  import {
    CSV_PRESETS,
    type CsvColumnMapping,
    type CsvEncodingSetting,
    type CsvPresetId,
    csvImporter,
  } from "../core/importers/csvImporter";
  import { emailImporter } from "../core/importers/emailImporter";
  import type { ImporterResult } from "../core/importers/types";
  import type { RawEvent } from "../core/types";
  import { ledgerState } from "../states/ledgerState.svelte";
  import { routerState } from "../states/routerState.svelte";

  let activeTab = $state<
    "mf_csv" | "csv" | "email" | "octopus" | "felica" | "ocr"
  >("mf_csv");
  let selectedAccountId = $state("");
  let showResetConfirm = $state(false);
  let isResetting = $state(false);

  // CSV 入力状態
  let csvPresetId = $state<CsvPresetId>("generic");
  let csvEncoding = $state<CsvEncodingSetting>("auto");
  let csvTextInput = $state("");
  let csvBinaryBytes = $state<Uint8Array | null>(null);
  let csvFileName = $state<string | null>(null);
  let useCustomMapping = $state(false);
  let customMapping = $state<CsvColumnMapping>({
    ...CSV_PRESETS[0].mapping,
  });

  // メール入力状態
  let emailInputs = $state<string[]>([]);
  let emailPasteInput = $state("");
  let emailFileNames = $state<string[]>([]);

  // プレビュー状態
  let parseResult = $state<ImporterResult | null>(null);
  let selectedEventIds = $state<Set<string>>(new Set());
  let statusMessage = $state<string | null>(null);
  let errorMessage = $state<string | null>(null);
  let isCommitting = $state(false);

  $effect(() => {
    if (!selectedAccountId && ledgerState.activeAccounts.length > 0) {
      selectedAccountId = ledgerState.activeAccounts[0].id;
    }
  });

  const handlePresetChange = () => {
    const preset = CSV_PRESETS.find((item) => item.id === csvPresetId);
    if (preset) {
      customMapping = { ...preset.mapping };
    }
  };

  const handleCsvFileChange = async (event: Event) => {
    errorMessage = null;
    statusMessage = null;
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) {
      return;
    }
    const sizeError = validateImportFileSize(file.size, MAX_IMPORT_FILE_BYTES);
    if (sizeError) {
      errorMessage = sizeError;
      input.value = "";
      return;
    }
    const buffer = await file.arrayBuffer();
    csvBinaryBytes = new Uint8Array(buffer);
    csvFileName = file.name;
    csvTextInput = "";
    statusMessage = `CSV ファイル「${file.name}」を読み込みました。解析ボタンを押してください。`;
  };

  const handleEmailFilesChange = async (event: Event) => {
    errorMessage = null;
    statusMessage = null;
    const input = event.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    if (files.length === 0) {
      return;
    }
    let totalBytes = 0;
    for (const file of files) {
      const singleError = validateImportFileSize(
        file.size,
        MAX_IMPORT_FILE_BYTES,
      );
      if (singleError) {
        errorMessage = `${file.name}: ${singleError}`;
        input.value = "";
        return;
      }
      totalBytes += file.size;
    }
    const totalError = validateImportFileSize(
      totalBytes,
      MAX_IMPORT_FILE_BYTES,
    );
    if (totalError) {
      errorMessage = `選択されたメールファイルの合計サイズが上限を超えています（${totalError}）。`;
      input.value = "";
      return;
    }
    const contents = await Promise.all(files.map((file) => file.text()));
    emailInputs = contents;
    emailFileNames = files.map((f) => f.name);
    statusMessage = `${files.length} 件の .eml ファイルを読み込みました。`;
  };

  const runCsvPreview = () => {
    errorMessage = null;
    statusMessage = null;
    const sourceData = csvBinaryBytes ?? csvTextInput;
    if (
      (typeof sourceData === "string" && sourceData.trim().length === 0) ||
      (sourceData instanceof Uint8Array && sourceData.length === 0)
    ) {
      errorMessage =
        "CSV ファイルを選択するか、CSV テキストを貼り付けてください。";
      return;
    }

    const res = csvImporter.parse(sourceData, {
      presetId: csvPresetId,
      encoding: csvEncoding,
      accountId: selectedAccountId || undefined,
      customMapping: useCustomMapping ? customMapping : undefined,
    });
    parseResult = res;
    selectedEventIds = new Set(res.events.map((ev) => ev.id));
  };

  const runEmailPreview = () => {
    errorMessage = null;
    statusMessage = null;
    const targets: string[] = [...emailInputs];
    if (emailPasteInput.trim().length > 0) {
      targets.push(emailPasteInput);
    }
    if (targets.length === 0) {
      errorMessage =
        ".eml ファイルを選択するか、メール本文を貼り付けてください。";
      return;
    }

    const res = emailImporter.parse(targets, {
      accountId: selectedAccountId || undefined,
    });
    parseResult = res;
    selectedEventIds = new Set(res.events.map((ev) => ev.id));
  };

  const selectedEvents = $derived<RawEvent[]>(
    parseResult
      ? parseResult.events.filter((ev) => selectedEventIds.has(ev.id))
      : [],
  );

  const reconcilePreview = $derived(
    selectedEvents.length > 0
      ? ledgerState.previewImport(selectedEvents, {
          defaultAccountId: selectedAccountId || undefined,
        })
      : null,
  );

  const toggleEventSelection = (id: string) => {
    const next = new Set(selectedEventIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    selectedEventIds = next;
  };

  const commitImport = async () => {
    if (isCommitting || selectedEvents.length === 0) {
      return;
    }
    isCommitting = true;
    errorMessage = null;
    try {
      const result = await ledgerState.commitImportedRawEvents(selectedEvents, {
        defaultAccountId: selectedAccountId || undefined,
      });
      statusMessage = `取り込み完了: 生ログ ${result.acceptedRawEvents.length} 件登録 / 新規取引 ${result.transactionsToCreate.length} 件 / 既存統合 ${result.transactionsToUpdate.length} 件 / 重複スキップ ${result.skippedAlreadyImportedCount} 件`;
      parseResult = null;
      selectedEventIds = new Set();
    } catch (err) {
      errorMessage =
        err instanceof Error ? err.message : "取り込みの保存に失敗しました。";
    } finally {
      isCommitting = false;
    }
  };
  const handleResetTransactions = async () => {
    if (isResetting) {
      return;
    }
    isResetting = true;
    errorMessage = null;
    try {
      const res = await ledgerState.resetTransactionsAndRawEvents();
      statusMessage = `ローカルの取引 ${res.deletedTransactions} 件・生ログ ${res.deletedRawEvents} 件を初期化しました（口座・カテゴリ・設定は保持されています）。`;
      showResetConfirm = false;
      parseResult = null;
      selectedEventIds = new Set();
    } catch (err) {
      errorMessage =
        err instanceof Error
          ? err.message
          : "取引データの初期化に失敗しました。";
    } finally {
      isResetting = false;
    }
  };
</script>

<section id="page-import" class="import-page">
  <header class="import-header">
    <h3 class="no-margin import-title">データ取り込み</h3>
    <button
      type="button"
      class="border small"
      onclick={() => routerState.navigate("timeline")}
    >
      <i aria-hidden="true">receipt_long</i>
      <span>タイムラインを見る</span>
    </button>
  </header>

  <nav class="import-tabs" aria-label="インポーター種別">
    <button
      type="button"
      class="small import-tab-btn"
      class:primary={activeTab === "mf_csv"}
      class:border={activeTab !== "mf_csv"}
      onclick={() => {
        activeTab = "mf_csv";
        parseResult = null;
      }}
    >
      <i aria-hidden="true">sync_alt</i>
      <span>MoneyForward CSV</span>
    </button>
    <button
      type="button"
      class="small import-tab-btn"
      class:primary={activeTab === "csv"}
      class:border={activeTab !== "csv"}
      onclick={() => {
        activeTab = "csv";
        parseResult = null;
      }}
    >
      <i aria-hidden="true">table_view</i>
      <span>汎用 CSV</span>
    </button>
    <button
      type="button"
      class="small import-tab-btn"
      class:primary={activeTab === "email"}
      class:border={activeTab !== "email"}
      onclick={() => {
        activeTab = "email";
        parseResult = null;
      }}
    >
      <i aria-hidden="true">mail</i>
      <span>メール / .eml</span>
    </button>
    <button
      type="button"
      class="small import-tab-btn"
      class:primary={activeTab === "octopus"}
      class:border={activeTab !== "octopus"}
      onclick={() => {
        activeTab = "octopus";
        parseResult = null;
      }}
    >
      <i aria-hidden="true">bolt</i>
      <span>オクトパスエナジー</span>
    </button>
    <button
      type="button"
      class="small import-tab-btn"
      class:primary={activeTab === "felica"}
      class:border={activeTab !== "felica"}
      onclick={() => {
        activeTab = "felica";
        parseResult = null;
      }}
    >
      <i aria-hidden="true">nfc</i>
      <span>FeliCa (WebUSB)</span>
    </button>
    <button
      type="button"
      class="small import-tab-btn"
      class:primary={activeTab === "ocr"}
      class:border={activeTab !== "ocr"}
      onclick={() => {
        activeTab = "ocr";
        parseResult = null;
      }}
    >
      <i aria-hidden="true">document_scanner</i>
      <span>レシート / OCR</span>
    </button>
  </nav>

  {#if errorMessage}
    <article class="error-container no-margin" role="alert">
      <p>{errorMessage}</p>
    </article>
  {/if}

  {#if statusMessage}
    <article class="secondary-container no-margin">
      <div class="row wrap">
        <i class="small" aria-hidden="true">check_circle</i>
        <span class="max">{statusMessage}</span>
        <button
          type="button"
          class="transparent small"
          onclick={() => routerState.navigate("timeline")}
        >
          タイムラインへ
        </button>
      </div>
    </article>
  {/if}

  <article class="no-margin border">
    <div class="field label suffix border">
      <select id="import-target-account" bind:value={selectedAccountId}>
        {#each ledgerState.activeAccounts as account (account.id)}
          <option value={account.id}>{account.name}</option>
        {/each}
      </select>
      <label for="import-target-account" class="active">
        取り込み先の標準口座
      </label>
      <i aria-hidden="true">arrow_drop_down</i>
    </div>
  </article>

  {#if activeTab === "mf_csv"}
    <MoneyForwardCsvPanel defaultAccountId={selectedAccountId} />
  {:else if activeTab === "csv"}
    <article class="no-margin border import-panel">
      <h5>CSV 明細インポート</h5>
      <div class="grid">
        <div class="s12 m6">
          <div class="field label suffix border no-margin">
            <select
              id="csv-preset-select"
              bind:value={csvPresetId}
              onchange={handlePresetChange}
            >
              {#each CSV_PRESETS as preset (preset.id)}
                <option value={preset.id}>{preset.label}</option>
              {/each}
            </select>
            <label for="csv-preset-select" class="active">形式プリセット</label>
            <i aria-hidden="true">arrow_drop_down</i>
          </div>
        </div>

        <div class="s12 m6">
          <div class="field label suffix border no-margin">
            <select id="csv-encoding-select" bind:value={csvEncoding}>
              <option value="auto">自動判別（UTF-8 / Shift_JIS）</option>
              <option value="utf-8">UTF-8</option>
              <option value="shift_jis">Shift_JIS</option>
              <option value="utf-16le">UTF-16LE</option>
            </select>
            <label for="csv-encoding-select" class="active">文字コード</label>
            <i aria-hidden="true">arrow_drop_down</i>
          </div>
        </div>
      </div>

      <div class="row wrap">
        <label class="button border">
          <i aria-hidden="true">upload_file</i>
          <span
            >{csvFileName
              ? `選択済み: ${csvFileName}`
              : "CSV ファイルを選択"}</span
          >
          <input
            type="file"
            accept=".csv,.tsv,text/csv"
            class="hidden-file-input"
            onchange={(e) => void handleCsvFileChange(e)}
          />
        </label>
        <label class="switch">
          <input type="checkbox" bind:checked={useCustomMapping} />
          <span>列番号を手動カスタマイズ</span>
        </label>
      </div>

      {#if useCustomMapping}
        <div class="grid mapping-grid">
          <div class="s6 m3">
            <div class="field label border no-margin">
              <input
                type="number"
                id="csv-map-date"
                min="0"
                bind:value={customMapping.dateColumn}
              />
              <label for="csv-map-date" class="active">日付列 (0始まり)</label>
            </div>
          </div>
          <div class="s6 m3">
            <div class="field label border no-margin">
              <input
                type="number"
                id="csv-map-amount"
                min="0"
                bind:value={customMapping.amountColumn}
              />
              <label for="csv-map-amount" class="active">金額列 (0始まり)</label
              >
            </div>
          </div>
          <div class="s6 m3">
            <div class="field label border no-margin">
              <input
                type="number"
                id="csv-map-payee"
                min="0"
                bind:value={customMapping.payeeColumn}
              />
              <label for="csv-map-payee" class="active">店舗/相手先列</label>
            </div>
          </div>
          <div class="s6 m3">
            <div class="field label border no-margin">
              <input
                type="number"
                id="csv-map-description"
                min="0"
                bind:value={customMapping.descriptionColumn}
              />
              <label for="csv-map-description" class="active">摘要列</label>
            </div>
          </div>
          <div class="s12">
            <label class="checkbox">
              <input type="checkbox" bind:checked={customMapping.invertSign} />
              <span>金額符号を反転する（クレカ明細の正数支出など）</span>
            </label>
          </div>
        </div>
      {/if}

      <div class="field textarea label border">
        <textarea
          id="csv-paste-area"
          rows="5"
          bind:value={csvTextInput}
          placeholder=" "
          oninput={() => {
            if (csvTextInput.trim()) {
              csvBinaryBytes = null;
              csvFileName = null;
            }
          }}></textarea>
        <label for="csv-paste-area" class:active={csvTextInput.length > 0}>
          または CSV テキストを直接貼り付け
        </label>
      </div>

      <nav class="right-align">
        <button type="button" class="primary" onclick={runCsvPreview}>
          <i aria-hidden="true">preview</i>
          <span>解析してプレビュー</span>
        </button>
      </nav>
    </article>
  {:else if activeTab === "email"}
    <article class="no-margin border import-panel">
      <h5>ローカル明細メール解析（HTML 非実行）</h5>
      <p class="small-text">
        HTML メールはスクリプトや画像タグを一切実行せずテキストのみ抽出します。
        ワンタイムパスワード（OTP）・セキュリティ警告・メルマガ等は自動的に破棄されます。
      </p>

      <div class="row wrap">
        <label class="button border">
          <i aria-hidden="true">drafts</i>
          <span>
            {emailFileNames.length > 0
              ? `${emailFileNames.length} 件の .eml 選択済み`
              : ".eml ファイルを選択（複数可）"}
          </span>
          <input
            type="file"
            accept=".eml,message/rfc822,text/plain"
            multiple
            class="hidden-file-input"
            onchange={(e) => void handleEmailFilesChange(e)}
          />
        </label>
      </div>

      <div class="field textarea label border">
        <textarea
          id="email-paste-area"
          rows="6"
          bind:value={emailPasteInput}
          placeholder=" "></textarea>
        <label for="email-paste-area" class:active={emailPasteInput.length > 0}>
          または利用明細メールの本文 / .eml 生テキストを貼り付け
        </label>
      </div>

      <nav class="right-align">
        <button type="button" class="primary" onclick={runEmailPreview}>
          <i aria-hidden="true">security</i>
          <span>安全に解析・仕分けプレビュー</span>
        </button>
      </nav>
    </article>
  {:else if activeTab === "octopus"}
    <OctopusEnergyPanel defaultAccountId={selectedAccountId} />
  {:else if activeTab === "felica"}
    <FelicaWebUsbPanel defaultAccountId={selectedAccountId} />
  {:else}
    <OcrReceiptPanel defaultAccountId={selectedAccountId} />
  {/if}

  {#if parseResult}
    <article class="no-margin border preview-panel">
      <h5>取り込みプレビュー</h5>

      <div class="row wrap preview-chips">
        <span class="chip small fill">
          抽出イベント: {parseResult.events.length} 件
        </span>
        <span class="chip small">
          自動破棄: {parseResult.discarded.length} 件
        </span>
        {#if reconcilePreview}
          <span class="chip small">
            新規取引候補: {reconcilePreview.transactionsToCreate.length} 件
          </span>
          <span class="chip small">
            既存との名寄せ/振替統合: {reconcilePreview.transactionsToUpdate
              .length} 件
          </span>
          <span class="chip small">
            重複スキップ: {reconcilePreview.skippedAlreadyImportedCount} 件
          </span>
        {/if}
      </div>

      {#if parseResult.discarded.length > 0}
        <details class="discarded-box">
          <summary class="bold small-text">
            安全に破棄・スキップされた項目（{parseResult.discarded.length} 件）
          </summary>
          <ul class="list border no-margin">
            {#each parseResult.discarded as item, idx (idx)}
              <li>
                <div class="max">
                  <div class="bold small-text">
                    {item.label ?? `項目 #${idx + 1}`}
                  </div>
                  <div class="small-text">{item.reason}</div>
                </div>
              </li>
            {/each}
          </ul>
        </details>
      {/if}

      {#if parseResult.events.length === 0}
        <p>取り込み可能な明細イベントはありませんでした。</p>
      {:else if activeTab === "octopus"}
        <OctopusEnergyPanel defaultAccountId={selectedAccountId} />
      {:else}
        <ul class="list border">
          {#each parseResult.events as ev (ev.id)}
            <li class="preview-event-row">
              <label class="checkbox">
                <input
                  type="checkbox"
                  aria-label={`${ev.occurredDate} ${ev.payee || ev.description} ¥${Math.abs(ev.amount).toLocaleString()} を取り込み対象に含める`}
                  checked={selectedEventIds.has(ev.id)}
                  onchange={() => toggleEventSelection(ev.id)}
                />
                <span></span>
              </label>
              <div class="max preview-event-meta">
                <div class="bold">
                  {ev.occurredDate} ・ {ev.payee || "（相手先なし）"}
                </div>
                <div class="small-text">{ev.description}</div>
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

        <nav class="right-align">
          <button
            type="button"
            class="primary"
            disabled={selectedEvents.length === 0 || isCommitting}
            onclick={() => void commitImport()}
          >
            <i aria-hidden="true">download_done</i>
            <span>
              {isCommitting
                ? "保存中..."
                : `選択した ${selectedEvents.length} 件を取り込む`}
            </span>
          </button>
        </nav>
      {/if}
    </article>
  {/if}
  <article class="no-margin border import-panel">
    <div class="reset-row">
      <div class="reset-desc">
        <h6 class="bold no-margin">
          ドッグフーディング用：ローカル取引・生ログ初期化
        </h6>
        <div class="small-text">
          取り込みテストをやり直す際に、口座・カテゴリ・設定を残したまま取引と生ログだけを初期化できます。
        </div>
      </div>
      {#if !showResetConfirm}
        <button
          type="button"
          class="border error-text small"
          onclick={() => (showResetConfirm = true)}
        >
          <i aria-hidden="true">delete_sweep</i>
          <span>取引・生ログを初期化</span>
        </button>
      {/if}
    </div>

    {#if showResetConfirm}
      <article class="error-container no-margin">
        <div class="bold">
          現在の取引 {ledgerState.transactions.length} 件と生ログ {ledgerState
            .rawEvents.length} 件をすべて削除しますか？
        </div>
        <div class="small-text">
          この操作は取り消せません。必要な場合は先に「設定」画面から JSON
          バックアップを保存してください。
        </div>
        <nav class="right-align no-margin">
          <button
            type="button"
            class="transparent link"
            disabled={isResetting}
            onclick={() => (showResetConfirm = false)}
          >
            キャンセル
          </button>
          <button
            type="button"
            class="error"
            disabled={isResetting}
            onclick={() => void handleResetTransactions()}
          >
            <i aria-hidden="true">delete_forever</i>
            <span>{isResetting ? "初期化中..." : "初期化を実行"}</span>
          </button>
        </nav>
      </article>
    {/if}
  </article>
</section>

<style lang="scss">
  .import-page {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .import-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    padding: 0;
    min-block-size: auto;
    gap: 0.75rem;
  }

  .import-title {
    flex: 1 0 auto;
    white-space: nowrap;
  }

  .import-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
  }

  .import-tab-btn {
    flex: 0 1 auto;
    white-space: nowrap;
  }

  .reset-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
  }

  .reset-desc {
    flex: 1 1 14rem;
    min-inline-size: 0;
  }

  .import-panel,
  .preview-panel {
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
  }

  .hidden-file-input {
    display: none;
  }

  .mapping-grid {
    padding: 0.75rem;
    border-radius: 0.75rem;
    background-color: var(--surface-container-low);
  }

  .preview-chips {
    gap: 0.4rem;
  }

  .discarded-box {
    padding: 0.75rem;
    border-radius: 0.75rem;
    background-color: var(--surface-container-low);
  }

  .preview-event-row {
    gap: 0.65rem;
  }

  .preview-event-meta {
    min-inline-size: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }
</style>
