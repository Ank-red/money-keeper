/**
 * CSV 明細インポーター
 *
 * Shift_JIS / UTF-8 / UTF-16 の自動判別・RFC 4180 準拠パーサー・
 * 列マッピングおよび国内主要カード/銀行/他社家計簿移行プリセットを提供する。
 */

import type {
  ImporterAdapter,
  ImporterDiscardItem,
  ImporterResult,
} from "./importerTypes.ts";
import type { RawEvent } from "./types.ts";

/** 対応する CSV 文字コード指定 */
export type CsvEncodingSetting = "auto" | "utf-8" | "shift_jis" | "utf-16le";

/** 定義済み CSV プリセット ID */
export type CsvPresetId =
  "generic" | "rakuten_card" | "smbc_card" | "mufg_bank" | "money_forward";

/** 列マッピング設定（0 始まりの列番号・未指定は `undefined`） */
export interface CsvColumnMapping {
  hasHeader: boolean;
  delimiter: "," | "\t" | ";";
  dateColumn: number;
  amountColumn?: number;
  outflowColumn?: number;
  inflowColumn?: number;
  payeeColumn?: number;
  descriptionColumn?: number;
  categoryColumn?: number;
  externalIdColumn?: number;
  /** 支出が正数で記載されているカード明細等で符号反転する場合 `true` */
  invertSign?: boolean;
}

/** CSV インポートオプション */
export interface CsvImportOptions {
  presetId?: CsvPresetId;
  encoding?: CsvEncodingSetting;
  accountId?: string;
  customMapping?: Partial<CsvColumnMapping>;
  now?: string;
}

/** CSV プリセット定義 */
export interface CsvPresetDefinition {
  id: CsvPresetId;
  label: string;
  description: string;
  mapping: CsvColumnMapping;
}

/** 代表的なカード・銀行・移行元向け CSV プリセット一覧 */
export const CSV_PRESETS: readonly [
  CsvPresetDefinition,
  ...CsvPresetDefinition[],
] = [
  {
    id: "generic",
    label: "汎用 CSV（ヘッダ自動検出）",
    description: "日付・金額・摘要列を含む一般的な CSV 明細",
    mapping: {
      hasHeader: true,
      delimiter: ",",
      dateColumn: 0,
      amountColumn: 1,
      payeeColumn: 2,
      descriptionColumn: 3,
      invertSign: false,
    },
  },
  {
    id: "rakuten_card",
    label: "楽天カード明細",
    description: "利用日・利用店名・利用金額（支出を負数変換）",
    mapping: {
      hasHeader: true,
      delimiter: ",",
      dateColumn: 0,
      payeeColumn: 1,
      descriptionColumn: 3,
      amountColumn: 4,
      invertSign: true,
    },
  },
  {
    id: "smbc_card",
    label: "三井住友カード（Vpass）",
    description: "ご利用日・ご利用先・ご利用金額（支出を負数変換）",
    mapping: {
      hasHeader: true,
      delimiter: ",",
      dateColumn: 0,
      payeeColumn: 1,
      amountColumn: 2,
      descriptionColumn: 3,
      invertSign: true,
    },
  },
  {
    id: "mufg_bank",
    label: "銀行入出金明細（支払／預り分離型）",
    description: "日付・摘要・お支払い金額・お預り金額",
    mapping: {
      hasHeader: true,
      delimiter: ",",
      dateColumn: 0,
      payeeColumn: 1,
      descriptionColumn: 2,
      outflowColumn: 3,
      inflowColumn: 4,
      invertSign: false,
    },
  },
  {
    id: "money_forward",
    label: "他社家計簿移行 CSV（マネーフォワード互換）",
    description: "日付・内容・金額（円）・大項目・ID に対応",
    mapping: {
      hasHeader: true,
      delimiter: ",",
      dateColumn: 1,
      payeeColumn: 2,
      amountColumn: 3,
      categoryColumn: 5,
      descriptionColumn: 7,
      externalIdColumn: 9,
      invertSign: false,
    },
  },
];

/** バイト列を指定または自動判別した文字コードで UTF-8 文字列へデコードする */
export function decodeCsvBytes(
  bytes: Uint8Array,
  encoding: CsvEncodingSetting = "auto",
): string {
  if (bytes.length === 0) {
    return "";
  }

  // BOM 判定
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }

  if (encoding !== "auto") {
    return new TextDecoder(encoding).decode(bytes);
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // 日本語銀行・カード明細で多い Shift_JIS へフォールバック
    try {
      return new TextDecoder("shift_jis").decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
}

/** RFC 4180 準拠で CSV テキストを二次元配列へパースする */
export function parseCsvRows(
  csvText: string,
  delimiter: "," | "\t" | ";" = ",",
): string[][] {
  const normalized = csvText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField.trim());
      currentField = "";
    } else if (ch === "\n") {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((cell) => cell.length > 0)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

/** 様々な日付表記を `YYYY-MM-DD` へ正規化する（不可時は `null`） */
export function normalizeCsvDate(raw: string): string | null {
  const cleaned = raw.normalize("NFKC").trim();
  const ymdMatch =
    /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[T\s].*)?$/.exec(cleaned);
  if (!ymdMatch) {
    return null;
  }
  const year = Number(ymdMatch[1]);
  const month = Number(ymdMatch[2]);
  const day = Number(ymdMatch[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dateObj = new Date(Date.UTC(year, month - 1, day));
  if (
    dateObj.getUTCFullYear() !== year ||
    dateObj.getUTCMonth() + 1 !== month ||
    dateObj.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** 通貨記号・カンマ・`△`/`▲` 付きの金額文字列を数値へ変換する（不可時は `null`） */
export function parseCsvAmount(raw: string): number | null {
  const cleaned = raw.normalize("NFKC").trim();
  if (!cleaned) {
    return null;
  }
  let negative = false;
  let body = cleaned;
  if (/^[△▲-]/.test(body) || /^\(.*\)$/.test(body)) {
    negative = true;
    body = body.replace(/^[△▲-]+/, "").replace(/^\((.*)\)$/, "$1");
  } else if (body.startsWith("+")) {
    body = body.slice(1);
  }
  const numericText = body.replace(/[¥￥円,\s]/g, "");
  if (!/^\d+(?:\.\d+)?$/.test(numericText)) {
    return null;
  }
  const parsed = Number(numericText);
  if (!Number.isFinite(parsed)) {
    return null;
  }
  return negative ? -parsed : parsed;
}

/** ヘッダ行の内容から汎用 CSV の列マッピングを自動推定する */
function detectMappingFromHeader(
  headerRow: readonly string[],
  baseMapping: CsvColumnMapping,
): CsvColumnMapping {
  const mapping: CsvColumnMapping = { ...baseMapping };
  const normalized = headerRow.map((h) => h.normalize("NFKC").toLowerCase());

  const findIndex = (keywords: readonly string[]): number | undefined => {
    const idx = normalized.findIndex((col) =>
      keywords.some((kw) => col.includes(kw)),
    );
    return idx >= 0 ? idx : undefined;
  };

  const dateIdx = findIndex(["日付", "利用日", "ご利用日", "取引日", "date"]);
  if (dateIdx !== undefined) {
    mapping.dateColumn = dateIdx;
  }

  const outflowIdx = findIndex(["お支払", "支払金額", "出金", "引落", "debit"]);
  const inflowIdx = findIndex(["お預り", "預入", "入金", "credit"]);
  if (outflowIdx !== undefined && inflowIdx !== undefined) {
    mapping.outflowColumn = outflowIdx;
    mapping.inflowColumn = inflowIdx;
    mapping.amountColumn = undefined;
  } else {
    const amountIdx = findIndex([
      "利用金額",
      "ご利用金額",
      "金額",
      "amount",
      "支払総額",
    ]);
    if (amountIdx !== undefined) {
      mapping.amountColumn = amountIdx;
    }
  }

  const payeeIdx = findIndex([
    "利用店",
    "ご利用先",
    "加盟店",
    "内容",
    "摘要",
    "店舗",
    "payee",
    "merchant",
  ]);
  if (payeeIdx !== undefined) {
    mapping.payeeColumn = payeeIdx;
  }

  const descIdx = findIndex([
    "メモ",
    "備考",
    "詳細",
    "摘要内容",
    "description",
  ]);
  if (descIdx !== undefined && descIdx !== mapping.payeeColumn) {
    mapping.descriptionColumn = descIdx;
  }

  const categoryIdx = findIndex([
    "カテゴリ",
    "カテゴリー",
    "大項目",
    "費目",
    "category",
  ]);
  if (categoryIdx !== undefined && categoryIdx !== mapping.payeeColumn) {
    if (descIdx === undefined && mapping.descriptionColumn === categoryIdx) {
      mapping.descriptionColumn = undefined;
    }
    if (categoryIdx !== mapping.descriptionColumn) {
      mapping.categoryColumn = categoryIdx;
    }
  }

  const extIdx = findIndex(["id", "取引id", "明細id"]);
  if (extIdx !== undefined) {
    mapping.externalIdColumn = extIdx;
  }

  return mapping;
}

function buildDeterministicCsvExternalId(params: {
  presetId: CsvPresetId;
  date: string;
  amount: number;
  payee: string;
  rowIndex: number;
}): string {
  const safePayee = params.payee
    .normalize("NFKC")
    .replace(/\s+/g, "_")
    .slice(0, 32);
  return `csv:${params.presetId}:${params.date}:${params.amount}:${safePayee}:${params.rowIndex}`;
}

function extractCsvRowSignedAmount(
  row: readonly string[],
  mapping: CsvColumnMapping,
): number | null {
  if (
    mapping.outflowColumn !== undefined ||
    mapping.inflowColumn !== undefined
  ) {
    const outVal =
      mapping.outflowColumn !== undefined
        ? parseCsvAmount(row[mapping.outflowColumn] ?? "")
        : null;
    const inVal =
      mapping.inflowColumn !== undefined
        ? parseCsvAmount(row[mapping.inflowColumn] ?? "")
        : null;
    if (outVal !== null && outVal !== 0) return -Math.abs(outVal);
    if (inVal !== null && inVal !== 0) return Math.abs(inVal);
    return null;
  }
  if (mapping.amountColumn !== undefined) {
    const parsedAmount = parseCsvAmount(row[mapping.amountColumn] ?? "");
    if (parsedAmount !== null) {
      return mapping.invertSign ? -parsedAmount : parsedAmount;
    }
  }
  return null;
}

function readOptionalCsvCell(
  row: readonly string[],
  columnIndex: number | undefined,
): string {
  return columnIndex !== undefined ? (row[columnIndex] ?? "").trim() : "";
}

function parseSingleCsvRow(
  row: readonly string[],
  rowIndex: number,
  params: {
    mapping: CsvColumnMapping;
    presetId: CsvPresetId;
    now: string;
    source: "csv";
    accountId?: string;
  },
): { event?: RawEvent; discard?: ImporterDiscardItem } {
  const { mapping, presetId, now, source, accountId } = params;
  const rawDate = row[mapping.dateColumn] ?? "";
  const occurredDate = normalizeCsvDate(rawDate);
  if (!occurredDate) {
    return {
      discard: {
        reason: `日付を解釈できませんでした (${rawDate || "空"})`,
        label: `行 ${rowIndex + 1}`,
        snippet: row.join(", ").slice(0, 80),
      },
    };
  }

  const amount = extractCsvRowSignedAmount(row, mapping);
  if (amount === null || amount === 0) {
    return {
      discard: {
        reason: "有効な金額が取得できないためスキップしました",
        label: `行 ${rowIndex + 1}`,
        snippet: row.join(", ").slice(0, 80),
      },
    };
  }

  const payee = readOptionalCsvCell(row, mapping.payeeColumn);
  const description = readOptionalCsvCell(row, mapping.descriptionColumn);
  const categoryHint = readOptionalCsvCell(row, mapping.categoryColumn);
  const rawExtId = readOptionalCsvCell(row, mapping.externalIdColumn);
  const externalId =
    rawExtId ||
    buildDeterministicCsvExternalId({
      presetId,
      date: occurredDate,
      amount,
      payee: payee || description,
      rowIndex,
    });
  const effectiveDescription =
    description && description !== payee ? description : "";

  return {
    event: {
      id: crypto.randomUUID(),
      source,
      externalId,
      importedAt: now,
      occurredDate,
      amount,
      description: effectiveDescription,
      payee: payee || undefined,
      accountId,
      payload: {
        presetId,
        rowIndex: rowIndex + 1,
        categoryHint: categoryHint || undefined,
        rawRow: row,
      },
    },
  };
}

/** CSV 明細インポーターアダプター実装 */
class CsvImporterAdapter implements ImporterAdapter<
  string | Uint8Array,
  CsvImportOptions
> {
  readonly id = "csv-importer";
  readonly name = "CSV 明細インポーター";
  readonly source = "csv" as const;
  readonly description =
    "カード会社・銀行・他社家計簿アプリからの CSV 明細を取り込みます。";

  parse(
    input: string | Uint8Array,
    options: CsvImportOptions = {},
  ): ImporterResult {
    const now = options.now ?? new Date().toISOString();
    const presetId: CsvPresetId = options.presetId ?? "generic";
    const preset =
      CSV_PRESETS.find((item) => item.id === presetId) ?? CSV_PRESETS[0];

    const text =
      typeof input === "string"
        ? input
        : decodeCsvBytes(input, options.encoding ?? "auto");

    let mapping: CsvColumnMapping = {
      ...preset.mapping,
      ...options.customMapping,
    };

    const rows = parseCsvRows(text, mapping.delimiter);
    const events: RawEvent[] = [];
    const discarded: ImporterDiscardItem[] = [];
    const warnings: string[] = [];

    if (rows.length === 0) {
      warnings.push("CSV データに行が含まれていません。");
      return {
        source: this.source,
        adapterId: this.id,
        events,
        discarded,
        warnings,
      };
    }

    let startIndex = 0;
    if (mapping.hasHeader) {
      if (presetId === "generic" && !options.customMapping) {
        mapping = detectMappingFromHeader(rows[0]!, mapping);
      }
      startIndex = 1;
    }

    const rowParams = {
      mapping,
      presetId,
      now,
      source: this.source,
      accountId: options.accountId,
    };
    for (let i = startIndex; i < rows.length; i++) {
      const outcome = parseSingleCsvRow(rows[i]!, i, rowParams);
      if (outcome.discard) discarded.push(outcome.discard);
      if (outcome.event) events.push(outcome.event);
    }

    return {
      source: this.source,
      adapterId: this.id,
      events,
      discarded,
      warnings,
    };
  }
}

/** 既定の CSV インポーターインスタンス */
export const csvImporter = new CsvImporterAdapter();
