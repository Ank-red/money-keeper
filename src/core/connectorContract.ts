/**
 * MoneyKeeper 共通コネクター契約・取り込みパイプライン型定義
 *
 * CSV・公開 API・FeliCa・OCR・メール等のすべての外部データ取得処理を
 * 共通の `RawEvent[]` 出力境界へ統一し、既存の `reconciler.ts` へ合流させる。
 */

import type { ImporterDiscardItem } from "./importerTypes";
import { previewRawEventImport } from "./reconciler";
import type {
  ImportReconcilePreview,
  ReconcileOptions,
} from "./reconcilerModel";
import type {
  Account,
  Category,
  CategoryKind,
  RawEvent,
  RawEventSource,
  Transaction,
} from "./types";

/** コネクター種別 */
export type ConnectorKind = "csv" | "api" | "felica" | "ocr" | "email";

/** 未登録口座の自動補完候補 */
export interface SuggestedAccount {
  name: string;
  categoryId: string;
  icon?: string;
}

/** 未登録カテゴリーの自動補完候補 */
export interface SuggestedCategory {
  name: string;
  kind: CategoryKind;
  color?: string;
  icon?: string;
}

/** コネクターによる変換結果 */
export interface ConnectorResult {
  /** コネクター識別子 */
  connectorId: string;
  /** コネクター種別 */
  kind: ConnectorKind;
  /** 出力される `RawEventSource` */
  source: RawEventSource;
  /** 変換された生ログイベント一覧 */
  events: RawEvent[];
  /** 安全にスキップ・破棄された項目 */
  discarded: ImporterDiscardItem[];
  /** 変換・解析上の警告メッセージ */
  warnings: string[];
  /** 未登録の場合に自動補完すべき口座候補 */
  suggestedAccounts: SuggestedAccount[];
  /** 未登録の場合に自動補完すべきカテゴリー候補 */
  suggestedCategories: SuggestedCategory[];
  /** 任意の付帯メタデータ（ファイル数・文字コード・API 集計等） */
  metadata?: Record<string, unknown>;
}

/** コネクター取り込み確定後の統一サマリ */
export interface ConnectorImportSummary {
  connectorId: string;
  extractedCount: number;
  acceptedRawCount: number;
  createdTransactionCount: number;
  updatedTransactionCount: number;
  duplicateSkippedCount: number;
  discardedCount: number;
  createdAccountNames: string[];
  createdCategoryNames: string[];
  warnings: string[];
}

/** すべての外部連携コネクターが実装する共通インターフェース */
export interface DataConnector<
  TInput = unknown,
  TOptions = Record<string, unknown>,
> {
  readonly id: string;
  readonly name: string;
  readonly kind: ConnectorKind;
  readonly source: RawEventSource;
  readonly description: string;
  isSupported?: () => boolean;
  parse(
    input: TInput,
    options?: TOptions,
  ): Promise<ConnectorResult> | ConnectorResult;
}

/**
 * コネクター出力の `RawEvent[]` を既存の `reconciler.ts` パイプラインでプレビュー評価する
 */
export function buildConnectorImportPreview(
  result: ConnectorResult,
  existingTransactions: readonly Transaction[],
  existingRawEvents: readonly RawEvent[],
  options: ReconcileOptions = {},
): ImportReconcilePreview {
  return previewRawEventImport(
    result.events,
    existingTransactions,
    existingRawEvents,
    options,
  );
}

/**
 * 既存口座一覧に存在しない `suggestedAccounts` を抽出し、補完対象のみ返す
 */
export function filterMissingSuggestedAccounts(
  suggested: readonly SuggestedAccount[],
  existingAccounts: readonly Account[],
): SuggestedAccount[] {
  const existingNames = new Set(
    existingAccounts.map((a) => a.name.trim().toLowerCase()),
  );
  const seen = new Set<string>();
  const missing: SuggestedAccount[] = [];

  for (const item of suggested) {
    const trimmed = item.name.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (existingNames.has(key) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    missing.push({
      name: trimmed,
      categoryId: item.categoryId,
      icon: item.icon,
    });
  }
  return missing;
}

/**
 * 既存カテゴリー一覧に存在しない `suggestedCategories` を抽出し、補完対象のみ返す
 */
export function filterMissingSuggestedCategories(
  suggested: readonly SuggestedCategory[],
  existingCategories: readonly Category[],
): SuggestedCategory[] {
  const existingKeys = new Set(
    existingCategories.map((c) => `${c.kind}:${c.name.trim().toLowerCase()}`),
  );
  const seen = new Set<string>();
  const missing: SuggestedCategory[] = [];

  for (const item of suggested) {
    const trimmed = item.name.trim();
    if (!trimmed) {
      continue;
    }
    const key = `${item.kind}:${trimmed.toLowerCase()}`;
    if (existingKeys.has(key) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    missing.push({
      name: trimmed,
      kind: item.kind,
      color: item.color,
      icon: item.icon,
    });
  }
  return missing;
}
