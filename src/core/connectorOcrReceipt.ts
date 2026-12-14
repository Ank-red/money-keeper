/**
 * レシート・決済履歴スクショ OCR コネクター
 *
 * - 初期バンドルを肥大化させないよう、ローカル OCR エンジン（`tesseract.js` WASM）は
 *   実行時に動的 `import("tesseract.js")` で遅延読み込みする。
 * - 標準の完全ローカル OCR に加え、ユーザーが任意で自身の Gemini API キーを
 *   端末ローカル設定した場合には構造化画像抽出アダプターへ切り替えられる。
 * - 抽出結果（`OcrDraftItem[]`）は即保存せず、プレビュー画面でユーザーが確認・手直ししてから
 *   共通の `RawEvent[]` として確定する設計とする。
 */

import type { ConnectorResult, DataConnector } from "./connectorContract";
import type { ImporterDiscardItem } from "./importerTypes";
import type { RawEvent } from "./types";

/** OCR エンジン種別 */
export type OcrEngineMode = "local_tesseract" | "gemini_api";

/** ユーザーがプレビュー画面で確認・手直しするための明細ドラフト */
export interface OcrDraftItem {
  id: string;
  date: string;
  payee: string;
  /** 正数（円） */
  amount: number;
  direction: "expense" | "income";
  description: string;
  categoryHint?: string;
  selected: boolean;
}

/** OCR 抽出結果 */
export interface OcrExtractionOutput {
  engine: OcrEngineMode;
  rawText: string;
  drafts: OcrDraftItem[];
  warnings: string[];
}

/** OCR コネクターオプション */
export interface OcrConnectorOptions {
  accountId?: string;
  engine?: OcrEngineMode;
  now?: string;
}

const GEMINI_KEY_STORAGE_KEY = "mk:ocr-gemini-key-v1";
const GEMINI_MODEL = "gemini-2.5-flash";

/** 任意設定の Gemini API キーを端末ローカル（localStorage）へ保存・削除する */
export function saveLocalGeminiApiKey(apiKey: string): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  const trimmed = apiKey.trim();
  try {
    if (!trimmed) {
      localStorage.removeItem(GEMINI_KEY_STORAGE_KEY);
    } else {
      localStorage.setItem(GEMINI_KEY_STORAGE_KEY, trimmed);
    }
  } catch {
    // ストレージ制限環境では無視
  }
}

/** 端末ローカルに保存された Gemini API キーを取得する */
export function loadLocalGeminiApiKey(): string {
  if (typeof localStorage === "undefined") {
    return "";
  }
  try {
    return localStorage.getItem(GEMINI_KEY_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

/** 日付文字列を `YYYY-MM-DD` へ正規化する */
function normalizeOcrDate(raw: string, fallbackYear: number): string | null {
  const cleaned = raw.trim();
  const fullMatch = cleaned.match(
    /(\d{4})\s*[/年.-]\s*(\d{1,2})\s*[/月.-]\s*(\d{1,2})/,
  );
  if (fullMatch) {
    const y = Number(fullMatch[1]);
    const m = Number(fullMatch[2]);
    const d = Number(fullMatch[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
  }
  const shortMatch = cleaned.match(
    /(?:^|\s)(\d{1,2})\s*[/月.-]\s*(\d{1,2})(?:\s|日|$)/,
  );
  if (shortMatch) {
    const m = Number(shortMatch[1]);
    const d = Number(shortMatch[2]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(fallbackYear).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
  }
  return null;
}

/** 金額文字列から整数円を抽出する */
function parseAmountFromLine(line: string): {
  amount: number;
  direction: "expense" | "income";
} | null {
  // ¥1,280 / -¥210 / +¥3,000 / 1,280円 など
  const yenMatch = line.match(/([+-−]?)\s*[¥￥]\s*([0-9][0-9,]{0,9})/);
  if (yenMatch) {
    const amount = Number(yenMatch[2].replace(/,/g, ""));
    if (Number.isFinite(amount) && amount > 0) {
      const sign = yenMatch[1];
      const isIncome =
        sign === "+" ||
        line.includes("チャージ") ||
        line.includes("入金") ||
        line.includes("払戻");
      return {
        amount: Math.round(amount),
        direction: isIncome ? "income" : "expense",
      };
    }
  }

  const suffixMatch = line.match(/([+-−]?)\s*([0-9][0-9,]{0,9})\s*円/);
  if (suffixMatch) {
    const amount = Number(suffixMatch[2].replace(/,/g, ""));
    if (Number.isFinite(amount) && amount > 0) {
      const sign = suffixMatch[1];
      const isIncome =
        sign === "+" ||
        line.includes("チャージ") ||
        line.includes("入金") ||
        line.includes("払戻");
      return {
        amount: Math.round(amount),
        direction: isIncome ? "income" : "expense",
      };
    }
  }

  return null;
}

/**
 * OCR 抽出テキストからレシートまたはモバイル ICOCA 等の決済履歴ドラフト群を構造化する
 */
export function parseReceiptTextToDrafts(
  rawText: string,
  fallbackDate: string = new Date().toISOString().slice(0, 10),
): OcrDraftItem[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return [];
  }

  const fallbackYear =
    Number(fallbackDate.slice(0, 4)) || new Date().getFullYear();

  // 1. 複数行履歴パターン（モバイル ICOCA / 決済履歴スクショ等：行ごとに日付または金額が並ぶ）
  const multiLineDrafts: OcrDraftItem[] = [];
  let activeDate = fallbackDate;

  for (const line of lines) {
    const detectedDate = normalizeOcrDate(line, fallbackYear);
    if (detectedDate) {
      activeDate = detectedDate;
    }

    // 合計・小計・お釣り・預り等のレシートサマリ行は後段の単一レシート判定に委ねる
    if (
      /^(小計|内税|外税|消費税|お預り|お預かり|お釣り|おつり|残高)/.test(line)
    ) {
      continue;
    }

    const parsedAmount = parseAmountFromLine(line);
    if (!parsedAmount) {
      continue;
    }

    // 履歴行のラベル部分から日付・金額文字列を取り除いて店舗・摘要を作る
    const cleanedLabel = line
      .replace(/\d{4}\s*[/年.-]\s*\d{1,2}\s*[/月.-]\s*\d{1,2}日?/g, "")
      .replace(/(?:^|\s)\d{1,2}\s*[/月.-]\s*\d{1,2}日?/g, "")
      .replace(/[+-−]?\s*[¥￥]\s*[0-9][0-9,]*/g, "")
      .replace(/[+-−]?\s*[0-9][0-9,]*\s*円/g, "")
      .replace(/\s+/g, " ")
      .trim();

    if (/^(合計|ご請求額|お買上計|総計)/.test(cleanedLabel)) {
      continue;
    }

    multiLineDrafts.push({
      id: crypto.randomUUID(),
      date: activeDate,
      payee: cleanedLabel || "OCR 抽出明細",
      amount: parsedAmount.amount,
      direction: parsedAmount.direction,
      description: cleanedLabel ? `OCR 読取: ${cleanedLabel}` : "OCR 読取",
      categoryHint:
        cleanedLabel.includes("乗車") || cleanedLabel.includes("駅")
          ? "交通費"
          : undefined,
      selected: true,
    });
  }

  // 合計行がある典型的なレシートの場合は「店舗名＋合計金額」を先頭候補として優先提示する
  const totalLine = lines.find((line) =>
    /(合計|ご請求|お買上計|総計|TOTAL)/i.test(line),
  );
  if (totalLine) {
    const totalAmount = parseAmountFromLine(totalLine);
    if (totalAmount) {
      const storeName =
        lines.find(
          (line) =>
            !normalizeOcrDate(line, fallbackYear) &&
            !parseAmountFromLine(line) &&
            line.length >= 2 &&
            line.length <= 40,
        ) ?? "レシート店舗";
      const receiptDate =
        lines
          .map((l) => normalizeOcrDate(l, fallbackYear))
          .find((d): d is string => d !== null) ?? fallbackDate;

      return [
        {
          id: crypto.randomUUID(),
          date: receiptDate,
          payee: storeName,
          amount: totalAmount.amount,
          direction: "expense",
          description: `レシート合計（OCR 読取）`,
          selected: true,
        },
        ...multiLineDrafts.map((item) => ({ ...item, selected: false })),
      ];
    }
  }

  return multiLineDrafts;
}

/**
 * 動的 `import("tesseract.js")` を用いてローカル WASM OCR を実行する
 */
export async function runLocalTesseractOcr(
  image: File | Blob | string,
  onProgress?: (progress: number, status: string) => void,
): Promise<OcrExtractionOutput> {
  onProgress?.(0.05, "OCR エンジンを読み込み中...");
  const tesseract = await import("tesseract.js");

  const result = await tesseract.recognize(image, "jpn+eng", {
    logger: (message: { status?: string; progress?: number }) => {
      if (typeof message.progress === "number") {
        onProgress?.(
          Math.min(0.95, Math.max(0.05, message.progress)),
          message.status ?? "解析中...",
        );
      }
    },
  });

  onProgress?.(1, "解析完了");
  const rawText = result.data.text ?? "";
  const drafts = parseReceiptTextToDrafts(rawText);
  const warnings: string[] = [];
  if (drafts.length === 0) {
    warnings.push(
      "金額を含む明細行を自動検出できませんでした。下のフォームから手動で行を追加または修正できます。",
    );
  }

  return {
    engine: "local_tesseract",
    rawText,
    drafts,
    warnings,
  };
}

/** Blob / File を Base64 文字列へ変換する */
async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

interface GeminiExtractItem {
  date?: unknown;
  payee?: unknown;
  amount?: unknown;
  direction?: unknown;
  description?: unknown;
  categoryHint?: unknown;
}

/**
 * ユーザー自身の Gemini API キーを用いて構造化画像抽出を実行する（端末から直接通信）
 */
export async function runGeminiVisionOcr(
  image: File | Blob,
  apiKey: string,
  fetcher: typeof fetch = fetch,
): Promise<OcrExtractionOutput> {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new Error("Gemini API キーを入力してください。");
  }

  const base64Data = await blobToBase64(image);
  const mimeType = image.type || "image/png";
  const today = new Date().toISOString().slice(0, 10);

  const prompt = [
    "この画像（レシートまたはモバイルICOCA等の決済履歴スクリーンショット）から家計簿明細を抽出してください。",
    `年が省略されている場合は ${today.slice(0, 4)} 年として YYYY-MM-DD 形式で出力してください。`,
    "以下の JSON 形式のみを返してください:",
    '{"items":[{"date":"YYYY-MM-DD","payee":"店舗名または利用内容","amount":1200,"direction":"expense","description":"補足メモ","categoryHint":"食費"}]}',
    "amount は正の整数（円）、direction は expense または income にしてください。",
  ].join("\n");

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
  const response = await fetcher(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": trimmedKey,
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data: base64Data } },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.1,
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`Gemini API 呼び出しエラー（HTTP ${response.status}）`);
  }

  const payload = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const rawText =
    payload.candidates?.[0]?.content?.parts
      ?.map((p) => p.text ?? "")
      .join("\n") ?? "";

  let parsedItems: GeminiExtractItem[] = [];
  const warnings: string[] = [];
  try {
    const obj = JSON.parse(rawText) as { items?: GeminiExtractItem[] };
    if (Array.isArray(obj.items)) {
      parsedItems = obj.items;
    }
  } catch {
    warnings.push(
      "構造化 JSON の解析に失敗したため、テキストベース抽出へフォールバックしました。",
    );
    return {
      engine: "gemini_api",
      rawText,
      drafts: parseReceiptTextToDrafts(rawText),
      warnings,
    };
  }

  const drafts: OcrDraftItem[] = parsedItems
    .map((item) => {
      const amount = Math.round(Math.abs(Number(item.amount ?? 0)));
      const dateStr =
        typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date)
          ? item.date
          : today;
      return {
        id: crypto.randomUUID(),
        date: dateStr,
        payee:
          typeof item.payee === "string" && item.payee.trim()
            ? item.payee.trim()
            : "OCR 抽出明細",
        amount,
        direction:
          item.direction === "income"
            ? ("income" as const)
            : ("expense" as const),
        description:
          typeof item.description === "string" ? item.description.trim() : "",
        categoryHint:
          typeof item.categoryHint === "string" && item.categoryHint.trim()
            ? item.categoryHint.trim()
            : undefined,
        selected: true,
      };
    })
    .filter((d) => Number.isFinite(d.amount) && d.amount > 0);

  if (drafts.length === 0) {
    warnings.push("画像から有効な明細を抽出できませんでした。");
  }

  return {
    engine: "gemini_api",
    rawText,
    drafts,
    warnings,
  };
}

/**
 * ユーザーが確認・手直しした `OcrDraftItem[]` を共通 `RawEvent[]` へ確定変換するコネクター
 */
export const ocrReceiptConnector: DataConnector<
  readonly OcrDraftItem[],
  OcrConnectorOptions
> = {
  id: "ocr-receipt",
  name: "レシート・スクショ OCR",
  kind: "ocr",
  source: "manual",
  description:
    "レシートや決済履歴スクショから抽出し、ユーザーが確認・修正した明細を RawEvent として取り込みます。",

  parse(
    drafts: readonly OcrDraftItem[],
    options: OcrConnectorOptions = {},
  ): ConnectorResult {
    const now = options.now ?? new Date().toISOString();
    const events: RawEvent[] = [];
    const discarded: ImporterDiscardItem[] = [];
    const warnings: string[] = [];

    for (const draft of drafts) {
      if (!draft.selected) {
        continue;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) {
        discarded.push({
          label: draft.payee || "OCR 行",
          reason: "日付が YYYY-MM-DD 形式ではないためスキップしました。",
        });
        continue;
      }
      const normalizedAmount = Math.round(Math.abs(draft.amount));
      if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) {
        discarded.push({
          label: draft.payee || "OCR 行",
          reason: "金額が 0 円以下のためスキップしました。",
        });
        continue;
      }

      events.push({
        id: crypto.randomUUID(),
        source: "manual",
        externalId: null,
        importedAt: now,
        occurredDate: draft.date,
        amount:
          draft.direction === "expense" ? -normalizedAmount : normalizedAmount,
        payee: draft.payee.trim() || "OCR 明細",
        description: draft.description.trim() || "OCR 取り込み",
        accountId: options.accountId,
        payload: {
          connectorId: this.id,
          ocrEngine: options.engine ?? "local_tesseract",
          categoryHint: draft.categoryHint,
        },
      });
    }

    if (events.length === 0) {
      warnings.push("取り込み対象として選択された有効な明細がありません。");
    }

    return {
      connectorId: this.id,
      kind: this.kind,
      source: this.source,
      events,
      discarded,
      warnings,
      suggestedAccounts: [],
      suggestedCategories: [],
    };
  },
};
