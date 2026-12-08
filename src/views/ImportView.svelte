<script lang="ts">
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

  let activeTab = $state<"csv" | "email" | "future">("csv");
  let selectedAccountId = $state("");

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
</script>

<section id="page-import" class="import-page">
  <header class="row wrap no-margin import-header">
    <h3 class="max no-margin">データ取り込み</h3>
    <button
      type="button"
      class="border"
      onclick={() => routerState.navigate("timeline")}
    >
      <i aria-hidden="true">receipt_long</i>
      <span>タイムラインを見る</span>
    </button>
  </header>

  <nav class="tabs no-margin" aria-label="インポーター種別">
    <button
      type="button"
      class="max"
      class:active={activeTab === "csv"}
      onclick={() => {
        activeTab = "csv";
        parseResult = null;
      }}
    >
      <i aria-hidden="true">table_view</i>
      <span>CSV 明細</span>
    </button>
    <button
      type="button"
      class="max"
      class:active={activeTab === "email"}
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
      class="max"
      class:active={activeTab === "future"}
      onclick={() => {
        activeTab = "future";
        parseResult = null;
      }}
    >
      <i aria-hidden="true">extension</i>
      <span>対応予定アダプター</span>
    </button>
  </nav>

  {#if errorMessage}
    <article class="error-container no-margin" role="alert">
      <p class="no-margin">{errorMessage}</p>
    </article>
  {/if}

  {#if statusMessage}
    <article class="secondary-container no-margin">
      <div class="row wrap no-margin">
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

  {#if activeTab !== "future"}
    <article class="no-margin border">
      <div class="field label suffix border no-margin">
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
  {/if}

  {#if activeTab === "csv"}
    <article class="no-margin border import-panel">
      <h5 class="no-margin">CSV 明細インポート</h5>
      <div class="grid no-margin">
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

      <div class="row wrap no-margin">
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
        <div class="grid no-margin mapping-grid">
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

      <div class="field textarea label border no-margin">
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

      <nav class="right-align no-margin">
        <button type="button" class="primary" onclick={runCsvPreview}>
          <i aria-hidden="true">preview</i>
          <span>解析してプレビュー</span>
        </button>
      </nav>
    </article>
  {:else if activeTab === "email"}
    <article class="no-margin border import-panel">
      <h5 class="no-margin">ローカル明細メール解析（HTML 非実行）</h5>
      <p class="no-margin small-text">
        HTML メールはスクリプトや画像タグを一切実行せずテキストのみ抽出します。
        ワンタイムパスワード（OTP）・セキュリティ警告・メルマガ等は自動的に破棄されます。
      </p>

      <div class="row wrap no-margin">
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

      <div class="field textarea label border no-margin">
        <textarea
          id="email-paste-area"
          rows="6"
          bind:value={emailPasteInput}
          placeholder=" "></textarea>
        <label for="email-paste-area" class:active={emailPasteInput.length > 0}>
          または利用明細メールの本文 / .eml 生テキストを貼り付け
        </label>
      </div>

      <nav class="right-align no-margin">
        <button type="button" class="primary" onclick={runEmailPreview}>
          <i aria-hidden="true">security</i>
          <span>安全に解析・仕分けプレビュー</span>
        </button>
      </nav>
    </article>
  {:else}
    <div class="grid no-margin">
      <article class="s12 m4 fill">
        <h6 class="bold no-margin">ICOCA / FeliCa</h6>
        <p class="small-text">
          交通系 IC カードの乗降履歴・物販・チャージを取り込む
          `IcocaAdapterContract` を予約定義済みです（WebUSB / NFC
          ブリッジ連携予定）。
        </p>
      </article>
      <article class="s12 m4 fill">
        <h6 class="bold no-margin">Mobiry Days</h6>
        <p class="small-text">
          Mobiry Days の乗車履歴・チャージ履歴を受け入れる
          `MobiryDaysAdapterContract` を定義済みです。
        </p>
      </article>
      <article class="s12 m4 fill">
        <h6 class="bold no-margin">公開 API (OAuth)</h6>
        <p class="small-text">
          オクトパスエナジー等の公開 API 連携向け
          `OAuthImporterContract`（トークン平文非保存契約）を整備済みです。
        </p>
      </article>
    </div>
  {/if}

  {#if parseResult}
    <article class="no-margin border preview-panel">
      <h5 class="no-margin">取り込みプレビュー</h5>

      <div class="row wrap no-margin preview-chips">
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
        <p class="no-margin">取り込み可能な明細イベントはありませんでした。</p>
      {:else}
        <ul class="list border no-margin">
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

        <nav class="right-align no-margin">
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
</section>

<style lang="scss">
  .import-page {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .import-header {
    padding: 0;
    min-block-size: auto;
    gap: 0.75rem;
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
