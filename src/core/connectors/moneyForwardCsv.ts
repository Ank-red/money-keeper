/**
 * MoneyForward ME 標準 CSV コネクター
 *
 * `ArrayBuffer` を受け取り UTF-8 / Shift_JIS（CP932）を自動判別してデコードし、
 * MoneyForward ME 標準 10 列（計算対象, 日付, 内容, 金額（円）, 保有金融機関, 大項目, 中項目, メモ, 振替, ID）を
 * 共通の `RawEvent[]` へ変換する。固有 `ID` による冪等な重複排除と未登録口座・カテゴリーの自動補完候補を出力する。
 */

import {
  inferAccountCategoryFromInstitutionName,
  isUncategorizedMajorCategoryDefault,
  isUnlinkedInstitutionDefault,
  pickCategoryColor,
} from "../importMapping";
import { decodeCsvBytes, parseCsvRows } from "../importers/csvImporter";
import type { ImporterDiscardItem } from "../importers/types";
import type { Account, CategoryKind, RawEvent } from "../types";
import type {
  ConnectorResult,
  DataConnector,
  SuggestedAccount,
  SuggestedCategory,
} from "./types";

/** MoneyForward ME CSV の入力形式 */
export type MoneyForwardCsvInput =
  | ArrayBuffer
  | Uint8Array
  | string
  | ReadonlyArray<{
      fileName: string;
      buffer: ArrayBuffer | Uint8Array;
    }>;

/** MoneyForward ME CSV コネクターオプション */
export interface MoneyForwardCsvOptions {
  /** 既定の口座 ID（保有金融機関が空欄または未解決時のフォールバック） */
  defaultAccountId?: string;
  /** 既存口座一覧（保有金融機関名からの自動紐付け用） */
  existingAccounts?: readonly Account[];
  /** `計算対象 = 0`（振替を除く）の行をスキップするか（既定: `false`） */
  skipNonCalculationRows?: boolean;
  /** 取り込み日時（テスト決定性のため注入可能） */
  now?: string;
}

interface MfColumnIndices {
  isTarget: number;
  date: number;
  content: number;
  amount: number;
  institution: number;
  majorCategory: number;
  minorCategory: number;
  memo: number;
  isTransfer: number;
  id: number;
}

const DEFAULT_MF_COLUMNS: MfColumnIndices = {
  isTarget: 0,
  date: 1,
  content: 2,
  amount: 3,
  institution: 4,
  majorCategory: 5,
  minorCategory: 6,
  memo: 7,
  isTransfer: 8,
  id: 9,
};

/** 金融機関名から初期口座カテゴリ ID とアイコンを推定する */
export function inferAccountCategoryFromInstitution(name: string): {
  categoryId: string;
  icon: string;
} {
  return inferAccountCategoryFromInstitutionName(name);
}

/** 日付文字列を `YYYY-MM-DD` へ正規化する */
function normalizeMfDate(raw: string): string | null {
  const trimmed = raw.trim().replace(/^\uFEFF/, "");
  if (!trimmed) {
    return null;
  }
  const match = trimmed.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dateObj = new Date(Date.UTC(year, month - 1, day));
  if (
    dateObj.getUTCFullYear() !== year ||
    dateObj.getUTCMonth() !== month - 1 ||
    dateObj.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** 金額文字列を整数円へ変換する */
function parseMfAmount(raw: string): number | null {
  const cleaned = raw
    .trim()
    .replace(/[¥￥円,\s]/g, "")
    .replace(/−/g, "-");
  if (!cleaned) {
    return null;
  }
  const value = Number(cleaned);
  if (!Number.isFinite(value)) {
    return null;
  }
  return Math.round(value);
}

/** ヘッダー行から MoneyForward ME の列インデックスを解決する */
function resolveMfColumns(headerRow: readonly string[]): {
  columns: MfColumnIndices;
  hasHeader: boolean;
} {
  const normalized = headerRow.map((cell) =>
    cell
      .trim()
      .replace(/^\uFEFF/, "")
      .toLowerCase(),
  );

  const findIndex = (
    candidates: readonly string[],
    fallback: number,
  ): number => {
    for (const candidate of candidates) {
      const idx = normalized.findIndex((h) => h === candidate);
      if (idx >= 0) {
        return idx;
      }
    }
    for (const candidate of candidates) {
      const idx = normalized.findIndex((h) => h.includes(candidate));
      if (idx >= 0) {
        return idx;
      }
    }
    return fallback;
  };

  const looksLikeHeader =
    normalized.some((h) => h.includes("日付")) ||
    normalized.some((h) => h.includes("金額")) ||
    normalized.some((h) => h.includes("計算対象")) ||
    normalized.some((h) => h.includes("保有金融機関"));

  if (!looksLikeHeader) {
    return { columns: { ...DEFAULT_MF_COLUMNS }, hasHeader: false };
  }

  return {
    hasHeader: true,
    columns: {
      isTarget: findIndex(["計算対象"], DEFAULT_MF_COLUMNS.isTarget),
      date: findIndex(["日付"], DEFAULT_MF_COLUMNS.date),
      content: findIndex(["内容", "摘要"], DEFAULT_MF_COLUMNS.content),
      amount: findIndex(
        ["金額（円）", "金額(円)", "金額"],
        DEFAULT_MF_COLUMNS.amount,
      ),
      institution: findIndex(
        ["保有金融機関", "金融機関", "口座"],
        DEFAULT_MF_COLUMNS.institution,
      ),
      majorCategory: findIndex(
        ["大項目", "カテゴリ"],
        DEFAULT_MF_COLUMNS.majorCategory,
      ),
      minorCategory: findIndex(["中項目"], DEFAULT_MF_COLUMNS.minorCategory),
      memo: findIndex(["メモ"], DEFAULT_MF_COLUMNS.memo),
      isTransfer: findIndex(["振替"], DEFAULT_MF_COLUMNS.isTransfer),
      id: findIndex(["id"], DEFAULT_MF_COLUMNS.id),
    },
  };
}

/** ID 欠落行用の決定論的フォールバックキーを生成する */
function buildDeterministicRowKey(
  date: string,
  amount: number,
  content: string,
  institution: string,
  rowIndex: number,
): string {
  const raw = `${date}|${amount}|${content}|${institution}|${rowIndex}`;
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return `mf:fallback-${date}-${hash.toString(16)}`;
}

/**
 * 単一の MoneyForward ME CSV テキストまたはバイナリを解析する内部関数
 */
function parseSingleMoneyForwardCsv(
  input: ArrayBuffer | Uint8Array | string,
  fileName: string,
  options: MoneyForwardCsvOptions,
  now: string,
): {
  events: RawEvent[];
  discarded: ImporterDiscardItem[];
  warnings: string[];
  suggestedAccounts: SuggestedAccount[];
  suggestedCategories: SuggestedCategory[];
  detectedEncoding: string;
} {
  let csvText: string;
  const detectedEncoding = typeof input === "string" ? "utf-8" : "auto";

  if (typeof input === "string") {
    csvText = input;
  } else {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    csvText = decodeCsvBytes(bytes, "auto");
  }

  const rows = parseCsvRows(csvText, ",");
  if (rows.length === 0) {
    return {
      events: [],
      discarded: [],
      warnings: [`${fileName}: CSV の内容が空です。`],
      suggestedAccounts: [],
      suggestedCategories: [],
      detectedEncoding,
    };
  }

  const { columns, hasHeader } = resolveMfColumns(rows[0]);
  const startIndex = hasHeader ? 1 : 0;

  const existingAccountByName = new Map<string, Account>();
  for (const acc of options.existingAccounts ?? []) {
    existingAccountByName.set(acc.name.trim().toLowerCase(), acc);
  }

  const events: RawEvent[] = [];
  const discarded: ImporterDiscardItem[] = [];
  const warnings: string[] = [];
  const suggestedAccountMap = new Map<string, SuggestedAccount>();
  const suggestedCategoryMap = new Map<string, SuggestedCategory>();
  const seenExternalIds = new Set<string>();

  for (let i = startIndex; i < rows.length; i++) {
    const row = rows[i];
    const rowLabel = `${fileName} 行 ${i + 1}`;
    const cell = (idx: number): string =>
      idx >= 0 ? (row[idx] ?? "").trim() : "";

    const dateStr = normalizeMfDate(cell(columns.date));
    const amount = parseMfAmount(cell(columns.amount));
    const content = cell(columns.content);
    const institution = cell(columns.institution);
    const majorCategory = cell(columns.majorCategory);
    const minorCategory = cell(columns.minorCategory);
    const memo = cell(columns.memo);
    const isTargetFlag = cell(columns.isTarget);
    const isTransferFlag = cell(columns.isTransfer);
    const mfId = cell(columns.id);

    if (!dateStr) {
      discarded.push({
        label: rowLabel,
        reason: "有効な日付が読み取れませんでした。",
        snippet: row.slice(0, 4).join(", ").slice(0, 80),
      });
      continue;
    }

    if (amount === null || amount === 0) {
      discarded.push({
        label: rowLabel,
        reason: "金額が 0 円または数値として解釈できませんでした。",
        snippet: content.slice(0, 80),
      });
      continue;
    }

    const isTransfer =
      isTransferFlag === "1" || isTransferFlag.toLowerCase() === "true";
    const isCalculationTarget = isTargetFlag !== "0";

    if (options.skipNonCalculationRows && !isCalculationTarget && !isTransfer) {
      discarded.push({
        label: rowLabel,
        reason: "計算対象外（計算対象=0）の行をスキップしました。",
        snippet: `${dateStr} ${content} (${amount}円)`,
      });
      continue;
    }

    // CSV 10 列目の固有 ID を変換・破棄せずそのまま externalId に格納する
    const externalId = mfId
      ? mfId
      : buildDeterministicRowKey(dateStr, amount, content, institution, i);

    if (seenExternalIds.has(externalId)) {
      discarded.push({
        label: rowLabel,
        reason:
          "同一インポート内で重複する MoneyForward ID をスキップしました。",
        snippet: externalId,
      });
      continue;
    }
    seenExternalIds.add(externalId);

    // 口座紐付け・自動補完候補の登録
    let resolvedAccountId: string | null | undefined = options.defaultAccountId;
    if (institution) {
      if (isUnlinkedInstitutionDefault(institution)) {
        resolvedAccountId = null;
      } else {
        const matchedAccount = existingAccountByName.get(
          institution.toLowerCase(),
        );
        if (matchedAccount) {
          resolvedAccountId = matchedAccount.id;
        } else if (!suggestedAccountMap.has(institution.toLowerCase())) {
          const inferred = inferAccountCategoryFromInstitution(institution);
          suggestedAccountMap.set(institution.toLowerCase(), {
            name: institution,
            categoryId: inferred.categoryId,
            icon: inferred.icon,
          });
        }
      }
    }

    // カテゴリーヒント・自動補完候補の登録（振替・未分類・現金・カードは既定未分類）
    const normalizedCategoryHint =
      majorCategory && !isUncategorizedMajorCategoryDefault(majorCategory)
        ? majorCategory
        : undefined;
    if (normalizedCategoryHint && !isTransfer) {
      const kind: CategoryKind = amount < 0 ? "expense" : "income";
      const catKey = `${kind}:${normalizedCategoryHint.toLowerCase()}`;
      if (!suggestedCategoryMap.has(catKey)) {
        suggestedCategoryMap.set(catKey, {
          name: normalizedCategoryHint,
          kind,
          color: pickCategoryColor(normalizedCategoryHint),
          icon: kind === "income" ? "payments" : "category",
        });
      }
    }

    // 中項目は空欄・「未分類」・大項目と同名のときに冗長連結せず、異なる値のみ保持する
    const effectiveMinorCategory =
      minorCategory &&
      minorCategory !== "未分類" &&
      minorCategory !== majorCategory
        ? minorCategory
        : undefined;

    // メモが空欄または内容と同一文字列の場合は二重表記を防ぐため空にする
    const effectiveMemo = memo && memo !== content ? memo : "";

    events.push({
      id: crypto.randomUUID(),
      source: "moneyforward-csv",
      externalId,
      importedAt: now,
      occurredDate: dateStr,
      amount,
      payee: content || undefined,
      description: effectiveMemo,
      accountId: resolvedAccountId,
      payload: {
        connectorId: "moneyforward-csv",
        fileName,
        mfId: mfId || undefined,
        isCalculationTarget,
        isTransfer,
        isTransferHint: isTransfer,
        accountNameHint: institution || undefined,
        majorCategory: majorCategory || undefined,
        categoryHint: normalizedCategoryHint,
        minorCategory: effectiveMinorCategory,
        rawMinorCategory: minorCategory || undefined,
        memo: memo || undefined,
      },
    });
  }

  return {
    events,
    discarded,
    warnings,
    suggestedAccounts: Array.from(suggestedAccountMap.values()),
    suggestedCategories: Array.from(suggestedCategoryMap.values()),
    detectedEncoding,
  };
}

/**
 * MoneyForward ME 標準 CSV コネクター実装
 */
export const moneyForwardCsvConnector: DataConnector<
  MoneyForwardCsvInput,
  MoneyForwardCsvOptions
> = {
  id: "moneyforward-csv",
  name: "MoneyForward ME CSV",
  kind: "csv",
  source: "moneyforward-csv",
  description:
    "MoneyForward ME 標準 10 列 CSV を UTF-8 / Shift_JIS 自動判別で取り込み、固有 ID で冪等に重複排除します。",

  parse(
    input: MoneyForwardCsvInput,
    options: MoneyForwardCsvOptions = {},
  ): ConnectorResult {
    const now = options.now ?? new Date().toISOString();
    const files: Array<{
      fileName: string;
      data: ArrayBuffer | Uint8Array | string;
    }> = Array.isArray(input)
      ? input.map((item) => ({ fileName: item.fileName, data: item.buffer }))
      : [{ fileName: "moneyforward.csv", data: input }];

    const allEvents: RawEvent[] = [];
    const allDiscarded: ImporterDiscardItem[] = [];
    const allWarnings: string[] = [];
    const accountSuggestions = new Map<string, SuggestedAccount>();
    const categorySuggestions = new Map<string, SuggestedCategory>();
    const seenExternalIds = new Set<string>();
    const encodings: Record<string, string> = {};

    for (const file of files) {
      const single = parseSingleMoneyForwardCsv(
        file.data,
        file.fileName,
        options,
        now,
      );
      encodings[file.fileName] = single.detectedEncoding;
      allWarnings.push(...single.warnings);
      allDiscarded.push(...single.discarded);

      for (const ev of single.events) {
        if (ev.externalId && seenExternalIds.has(ev.externalId)) {
          allDiscarded.push({
            label: file.fileName,
            reason:
              "複数ファイル間で重複する MoneyForward ID をスキップしました。",
            snippet: ev.externalId,
          });
          continue;
        }
        if (ev.externalId) {
          seenExternalIds.add(ev.externalId);
        }
        allEvents.push(ev);
      }

      for (const acc of single.suggestedAccounts) {
        const key = acc.name.toLowerCase();
        if (!accountSuggestions.has(key)) {
          accountSuggestions.set(key, acc);
        }
      }

      for (const cat of single.suggestedCategories) {
        const key = `${cat.kind}:${cat.name.toLowerCase()}`;
        if (!categorySuggestions.has(key)) {
          categorySuggestions.set(key, cat);
        }
      }
    }

    return {
      connectorId: this.id,
      kind: this.kind,
      source: this.source,
      events: allEvents,
      discarded: allDiscarded,
      warnings: allWarnings,
      suggestedAccounts: Array.from(accountSuggestions.values()),
      suggestedCategories: Array.from(categorySuggestions.values()),
      metadata: {
        fileCount: files.length,
        encodings,
      },
    };
  },
};
