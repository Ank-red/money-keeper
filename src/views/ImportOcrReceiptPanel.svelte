<script lang="ts">
  import { onMount } from "svelte";
  import {
    MAX_IMPORT_FILE_BYTES,
    validateImportFileSize,
  } from "../core/backup.ts";
  import type {
    OcrDraftItem,
    OcrEngineMode,
  } from "../core/connectorOcrReceipt.ts";
  import {
    loadLocalGeminiApiKey,
    ocrReceiptConnector,
    runGeminiVisionOcr,
    runLocalTesseractOcr,
    saveLocalGeminiApiKey,
  } from "../core/connectorOcrReceipt.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";

  interface Props {
    defaultAccountId?: string;
  }

  let { defaultAccountId = "" }: Props = $props();

  let engineMode = $state<OcrEngineMode>("local_tesseract");
  let geminiApiKey = $state("");
  let imageFile = $state<File | null>(null);
  let imagePreviewUrl = $state<string | null>(null);

  let isRunning = $state(false);
  let progressRatio = $state(0);
  let progressLabel = $state("");
  let rawOcrText = $state("");
  let drafts = $state<OcrDraftItem[]>([]);
  let errorMessage = $state<string | null>(null);
  let statusMessage = $state<string | null>(null);

  onMount(() => {
    geminiApiKey = loadLocalGeminiApiKey();
    return () => {
      if (imagePreviewUrl) {
        URL.revokeObjectURL(imagePreviewUrl);
      }
    };
  });

  const handleImageSelect = (event: Event) => {
    errorMessage = null;
    statusMessage = null;
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) {
      return;
    }
    const sizeErr = validateImportFileSize(file.size, MAX_IMPORT_FILE_BYTES);
    if (sizeErr) {
      errorMessage = sizeErr;
      input.value = "";
      return;
    }
    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
    }
    imageFile = file;
    imagePreviewUrl = URL.createObjectURL(file);
    drafts = [];
    rawOcrText = "";
    statusMessage = `画像「${file.name}」を選択しました。「画像を解析」を押してください。`;
  };

  const runOcr = async () => {
    if (!imageFile || isRunning) {
      errorMessage =
        "先にレシートまたは決済履歴のスクリーンショットを選択してください。";
      return;
    }
    errorMessage = null;
    statusMessage = null;
    isRunning = true;
    progressRatio = 0.05;
    progressLabel = "解析を開始しています...";

    try {
      const output =
        engineMode === "gemini_api"
          ? await runGeminiVisionOcr(imageFile, geminiApiKey)
          : await runLocalTesseractOcr(imageFile, (ratio, label) => {
              progressRatio = ratio;
              progressLabel = label;
            });

      rawOcrText = output.rawText;
      drafts = output.drafts;
      statusMessage =
        output.warnings.length > 0
          ? output.warnings.join(" ")
          : `${output.drafts.length} 件の明細候補を抽出しました。内容を確認・修正してから取り込んでください。`;
    } catch (err) {
      errorMessage =
        err instanceof Error ? err.message : "画像の OCR 解析に失敗しました。";
    } finally {
      isRunning = false;
    }
  };

  const addEmptyDraft = () => {
    drafts = [
      ...drafts,
      {
        id: crypto.randomUUID(),
        date: new Date().toISOString().slice(0, 10),
        payee: "",
        amount: 0,
        direction: "expense",
        description: "",
        selected: true,
      },
    ];
  };

  const removeDraft = (id: string) => {
    drafts = drafts.filter((d) => d.id !== id);
  };

  const selectedCount = $derived(
    drafts.filter((d) => d.selected && d.amount > 0).length,
  );

  const handleCommitDrafts = async () => {
    if (selectedCount === 0 || isRunning) {
      return;
    }
    isRunning = true;
    errorMessage = null;
    try {
      const result = await ocrReceiptConnector.parse(drafts, {
        accountId: defaultAccountId || undefined,
        engine: engineMode,
      });
      if (result.events.length === 0) {
        errorMessage =
          result.warnings[0] ?? "取り込み可能な有効明細がありません。";
        return;
      }
      const summary = await ledgerState.commitConnectorResult(result, {
        defaultAccountId: defaultAccountId || undefined,
        autoCreateMissing: false,
      });
      statusMessage = `OCR 確定明細を取り込みました（新規取引 ${summary.createdTransactionCount} 件）。`;
      drafts = [];
    } catch (err) {
      errorMessage =
        err instanceof Error ? err.message : "明細の保存に失敗しました。";
    } finally {
      isRunning = false;
    }
  };
</script>

<article class="no-margin border ocr-panel">
  <h5>レシート・決済履歴スクショ OCR 取り込み</h5>
  <p class="small-text">
    標準では端末内完結のローカル OCR（Tesseract.js WASM
    を実行時のみ遅延読み込み）で解析します。
    抽出した明細は即保存せず、下のプレビュー表で確認・手直ししてから確定できます。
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

  <div class="grid">
    <div class="s12 m6">
      <div class="field label suffix border no-margin">
        <select id="ocr-engine-select" bind:value={engineMode}>
          <option value="local_tesseract">ローカル完結 OCR（標準・WASM）</option
          >
          <option value="gemini_api">
            Gemini API 構造化抽出（任意・自身の API キー）
          </option>
        </select>
        <label for="ocr-engine-select" class="active">解析エンジン</label>
        <i aria-hidden="true">arrow_drop_down</i>
      </div>
    </div>

    <div class="s12 m6 row middle-align ocr-upload-row">
      <label class="button border max">
        <i aria-hidden="true">add_photo_alternate</i>
        <span
          >{imageFile ? imageFile.name : "レシート / スクショ画像を選択"}</span
        >
        <input
          type="file"
          accept="image/*"
          class="hidden-input"
          disabled={isRunning}
          onchange={handleImageSelect}
        />
      </label>
      <button
        type="button"
        class="primary"
        disabled={!imageFile || isRunning}
        onclick={() => void runOcr()}
      >
        <i aria-hidden="true">document_scanner</i>
        <span>{isRunning ? "解析中..." : "画像を解析"}</span>
      </button>
    </div>
  </div>

  {#if engineMode === "gemini_api"}
    <div class="row wrap gemini-key-row">
      <div class="field label border no-margin max">
        <input
          type="password"
          id="ocr-gemini-api-key"
          bind:value={geminiApiKey}
          placeholder=" "
        />
        <label for="ocr-gemini-api-key" class:active={geminiApiKey.length > 0}>
          ご自身の Gemini API キー（端末ローカル設定・外部中継なし）
        </label>
      </div>
      <button
        type="button"
        class="border"
        onclick={() => {
          saveLocalGeminiApiKey(geminiApiKey);
          statusMessage = geminiApiKey.trim()
            ? "Gemini API キーをこの端末に保存しました。"
            : "端末に保存された Gemini API キーを削除しました。";
        }}
      >
        端末に保存
      </button>
    </div>
  {/if}

  {#if isRunning}
    <div class="progress-box">
      <div class="small-text">
        {progressLabel} ({Math.round(progressRatio * 100)}%)
      </div>
      <progress value={progressRatio} max="1"></progress>
    </div>
  {/if}

  {#if imagePreviewUrl}
    <div class="image-preview-wrap">
      <img
        src={imagePreviewUrl}
        alt="選択したレシートまたは履歴スクリーンショット"
        class="image-preview"
      />
    </div>
  {/if}

  <div class="draft-editor-box">
    <div class="row wrap">
      <h6 class="bold max no-margin">抽出明細のプレビュー確認・手直し</h6>
      <button type="button" class="border small" onclick={addEmptyDraft}>
        <i aria-hidden="true">add</i>
        <span>行を手動追加</span>
      </button>
    </div>

    {#if drafts.length === 0}
      <p class="small-text no-margin">
        画像を解析するとここに明細候補が表示されます（手動で追加することもできます）。
      </p>
    {:else}
      <div class="draft-list">
        {#each drafts as draft (draft.id)}
          <div class="draft-row">
            <label class="checkbox">
              <input type="checkbox" bind:checked={draft.selected} />
              <span></span>
            </label>
            <input
              type="date"
              aria-label="日付"
              class="draft-input"
              bind:value={draft.date}
            />
            <input
              type="text"
              aria-label="店舗・内容"
              placeholder="店舗名・利用内容"
              class="draft-input max"
              bind:value={draft.payee}
            />
            <select
              aria-label="収支区分"
              class="draft-input"
              bind:value={draft.direction}
            >
              <option value="expense">支出</option>
              <option value="income">収入/チャージ</option>
            </select>
            <input
              type="number"
              aria-label="金額"
              min="0"
              class="draft-input amount-input"
              bind:value={draft.amount}
            />
            <button
              type="button"
              class="circle transparent small error-text"
              aria-label="この行を削除"
              onclick={() => removeDraft(draft.id)}
            >
              <i aria-hidden="true">delete</i>
            </button>
          </div>
        {/each}
      </div>

      <nav class="right-align">
        <button
          type="button"
          class="primary"
          disabled={selectedCount === 0 || isRunning}
          onclick={() => void handleCommitDrafts()}
        >
          <i aria-hidden="true">download_done</i>
          <span>確認済みの {selectedCount} 件を確定取り込み</span>
        </button>
      </nav>
    {/if}
  </div>

  {#if rawOcrText}
    <details class="raw-text-box">
      <summary class="small-text bold">OCR 生テキストを表示</summary>
      <pre class="raw-ocr-pre">{rawOcrText}</pre>
    </details>
  {/if}
</article>

<style>
  .ocr-panel {
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
  }

  .ocr-upload-row,
  .gemini-key-row {
    align-items: center;
    gap: 0.5rem;
  }

  .hidden-input {
    display: none;
  }

  .progress-box {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .image-preview-wrap {
    display: flex;
    justify-content: center;
    padding: 0.5rem;
    background-color: var(--surface-container-low);
    border-radius: 0.75rem;
  }

  .image-preview {
    max-inline-size: 100%;
    max-block-size: 14rem;
    object-fit: contain;
    border-radius: 0.5rem;
  }

  .draft-editor-box {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
  }

  .draft-list {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .draft-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
    padding: 0.5rem;
    background-color: var(--surface-container-low);
    border: 1px solid var(--outline-variant);
    border-radius: 0.5rem;
  }

  .draft-input {
    padding: 0.3rem 0.45rem;
    font: inherit;
    color: var(--on-surface);
    background-color: var(--surface);
    border: 1px solid var(--outline-variant);
    border-radius: 0.375rem;
  }

  .amount-input {
    inline-size: 6.5rem;
    text-align: right;
  }

  .raw-text-box {
    padding: 0.65rem 0.85rem;
    background-color: var(--surface-container-low);
    border-radius: 0.5rem;
  }

  .raw-ocr-pre {
    margin: 0.5rem 0 0;
    font-size: 0.8rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
