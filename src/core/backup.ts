/**
 * MoneyKeeper 全件 JSON バックアップ＆バリデーション付きアトミック復元
 *
 * 全 Dexie テーブルをスキーマバージョン付き JSON としてエクスポートし、 復元時は事前の厳格検証に通った場合のみ単一 RW
 * トランザクションで置換する。
 */

import {
  isPlainRecord,
  MAX_SAFE_MONEY_AMOUNT,
  validateAccountCategories,
  validateAccounts,
  validateAppSettings,
  validateBudgets,
  validateCategories,
  validateCustomPages,
  validateImportMappingRules,
  validateRawEvents,
  validateTransactions,
} from "./backupValidation.ts";
import type { MoneyKeeperDatabase } from "./db.ts";
import { createDefaultAccountCategories } from "./db.ts";
import type {
  Account,
  AccountCategory,
  AppSettings,
  Budget,
  Category,
  CustomPage,
  ImportMappingRule,
  RawEvent,
  Transaction,
} from "./types.ts";

export { MAX_SAFE_MONEY_AMOUNT };

/** バックアップ形式の現在スキーマバージョン（単一最新スキーマ） */
export const BACKUP_SCHEMA_VERSION = 5;

/** インポート・バックアップファイルの最大許可サイズ（16 MB） */
export const MAX_IMPORT_FILE_BYTES = 16 * 1024 * 1024;

/** ファイルサイズが上限以内かを検証する（超過時はエラーメッセージを返す） */
export function validateImportFileSize(
  fileSizeBytes: number,
  maxBytes: number = MAX_IMPORT_FILE_BYTES,
): string | null {
  if (!Number.isFinite(fileSizeBytes) || fileSizeBytes < 0) {
    return "ファイルサイズを確認できませんでした。";
  }
  if (fileSizeBytes > maxBytes) {
    const maxMb = Math.round(maxBytes / (1024 * 1024));
    return `ファイルサイズが上限（${maxMb} MB）を超えているため読み込めません。`;
  }
  return null;
}

/** バックアップ内の全テーブルデータ集合 */
export interface MoneyKeeperBackupData {
  accountCategories?: AccountCategory[];
  accounts: Account[];
  categories: Category[];
  rawEvents: RawEvent[];
  transactions: Transaction[];
  budgets: Budget[];
  appSettings: AppSettings[];
  customPages: CustomPage[];
  importMappingRules?: ImportMappingRule[];
}

/** スキーマバージョン付き JSON バックアップ構造 */
export interface MoneyKeeperBackup {
  schemaVersion: number;
  appName: "MoneyKeeper";
  exportedAt: string;
  data: MoneyKeeperBackupData;
}

/** バックアップ復元時の件数サマリ */
export interface BackupSummaryCounts {
  accountCategories: number;
  accounts: number;
  categories: number;
  rawEvents: number;
  transactions: number;
  budgets: number;
  appSettings: number;
  customPages: number;
}

/** 全テーブルデータからスキーマバージョン付きバックアップペイロードを生成する（純粋関数） */
export function createBackupPayload(
  data: MoneyKeeperBackupData,
  now: string = new Date().toISOString(),
): MoneyKeeperBackup {
  return {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appName: "MoneyKeeper",
    exportedAt: now,
    data: {
      accountCategories: structuredClone(
        data.accountCategories ?? createDefaultAccountCategories(),
      ),
      accounts: structuredClone(data.accounts),
      categories: structuredClone(data.categories),
      rawEvents: structuredClone(data.rawEvents),
      transactions: structuredClone(data.transactions),
      budgets: structuredClone(data.budgets),
      appSettings: structuredClone(data.appSettings),
      customPages: structuredClone(data.customPages),
      importMappingRules: structuredClone(data.importMappingRules ?? []),
    },
  };
}

/** 全テーブルデータを整形済み JSON 文字列へシリアライズする */
export function serializeBackupJson(
  data: MoneyKeeperBackupData,
  now: string = new Date().toISOString(),
): string {
  return JSON.stringify(createBackupPayload(data, now), null, 2);
}

/**
 * JSON 文字列を厳密にパース・検証し、安全な v2 正規化済み `MoneyKeeperBackup` を返す
 *
 * `customCss` はサニタイザを通して無害化し、プロトタイプ汚染キーも拒否する。
 */
export function parseAndValidateBackup(jsonText: string): MoneyKeeperBackup {
  if (typeof jsonText !== "string" || jsonText.trim().length === 0) {
    throw new Error("バックアップ JSON が空です。");
  }
  if (jsonText.length > MAX_IMPORT_FILE_BYTES) {
    throw new Error(
      `バックアップファイルサイズが大きすぎます（上限: ${MAX_IMPORT_FILE_BYTES} bytes）。`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("バックアップファイルの JSON 構文が不正です。");
  }

  if (!isPlainRecord(parsed)) {
    throw new Error("バックアップのルートオブジェクトが不正です。");
  }
  const rawAppName = parsed["appName"];
  if (rawAppName !== undefined && rawAppName !== "MoneyKeeper") {
    throw new Error("MoneyKeeper 以外のバックアップファイルは復元できません。");
  }

  const schemaVersion = parsed["schemaVersion"];
  if (schemaVersion !== BACKUP_SCHEMA_VERSION) {
    throw new Error(
      `未対応のバックアップスキーマバージョンです（version=${String(schemaVersion)}、必要=${BACKUP_SCHEMA_VERSION}）。`,
    );
  }

  const rawData = parsed["data"];
  if (!isPlainRecord(rawData)) {
    throw new Error("バックアップ内の data セクションが見つかりません。");
  }

  const now = new Date().toISOString();
  const data = rawData;
  const accountCategories = validateAccountCategories(
    data["accountCategories"],
  );
  const validCategoryIds = new Set(accountCategories.map((c) => c.id));
  const accounts = validateAccounts(data["accounts"], validCategoryIds);
  const categories = validateCategories(data["categories"]);
  const rawEvents = validateRawEvents(data["rawEvents"]);
  const transactions = validateTransactions(data["transactions"]);
  const budgets = validateBudgets(data["budgets"]);
  const customPages = validateCustomPages(data["customPages"], now);
  const appSettings = validateAppSettings(
    data["appSettings"],
    customPages,
    now,
  );
  const importMappingRules = validateImportMappingRules(
    data["importMappingRules"],
    now,
  );

  const rawExportedAt = parsed["exportedAt"];
  return {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appName: "MoneyKeeper",
    exportedAt:
      typeof rawExportedAt === "string" && rawExportedAt.length > 0
        ? rawExportedAt
        : now,
    data: {
      accountCategories,
      accounts,
      categories,
      rawEvents,
      transactions,
      budgets,
      appSettings,
      customPages,
      importMappingRules,
    },
  };
}

/** バックアップ内容の各テーブル件数サマリを返す */
export function summarizeBackupCounts(
  backup: MoneyKeeperBackup,
): BackupSummaryCounts {
  return {
    accountCategories: backup.data.accountCategories?.length ?? 0,
    accounts: backup.data.accounts.length,
    categories: backup.data.categories.length,
    rawEvents: backup.data.rawEvents.length,
    transactions: backup.data.transactions.length,
    budgets: backup.data.budgets.length,
    appSettings: backup.data.appSettings.length,
    customPages: backup.data.customPages.length,
  };
}

/** Dexie データベースの全テーブルを読み取り整合スナップショットとして JSON 出力する */
export async function exportDatabaseBackup(
  database: MoneyKeeperDatabase,
): Promise<string> {
  const snapshot = await database.transaction(
    "r",
    [
      database.accountCategories,
      database.accounts,
      database.categories,
      database.rawEvents,
      database.transactions,
      database.budgets,
      database.appSettings,
      database.customPages,
      database.importMappingRules,
    ],
    async (): Promise<MoneyKeeperBackupData> => {
      const [
        accountCategories,
        accounts,
        categories,
        rawEvents,
        transactions,
        budgets,
        appSettings,
        customPages,
        importMappingRules,
      ] = await Promise.all([
        database.accountCategories.toArray(),
        database.accounts.toArray(),
        database.categories.toArray(),
        database.rawEvents.toArray(),
        database.transactions.toArray(),
        database.budgets.toArray(),
        database.appSettings.toArray(),
        database.customPages.toArray(),
        database.importMappingRules.toArray(),
      ]);

      return {
        accountCategories,
        accounts,
        categories,
        rawEvents,
        transactions,
        budgets,
        appSettings,
        customPages,
        importMappingRules,
      };
    },
  );

  return serializeBackupJson(snapshot);
}

/** バックアップ JSON を検証し、単一 RW トランザクション内で全テーブルをアトミックに復元する */
export async function importDatabaseBackup(
  database: MoneyKeeperDatabase,
  jsonText: string,
): Promise<BackupSummaryCounts> {
  const validated = parseAndValidateBackup(jsonText);

  await database.transaction(
    "rw",
    [
      database.accountCategories,
      database.accounts,
      database.categories,
      database.rawEvents,
      database.transactions,
      database.budgets,
      database.appSettings,
      database.customPages,
      database.importMappingRules,
    ],
    async () => {
      await Promise.all([
        database.accountCategories.clear(),
        database.accounts.clear(),
        database.categories.clear(),
        database.rawEvents.clear(),
        database.transactions.clear(),
        database.budgets.clear(),
        database.appSettings.clear(),
        database.customPages.clear(),
        database.importMappingRules.clear(),
      ]);

      const { data } = validated;
      if (data.accountCategories && data.accountCategories.length > 0) {
        await database.accountCategories.bulkPut(data.accountCategories);
      }
      if (data.accounts.length > 0) {
        await database.accounts.bulkPut(data.accounts);
      }
      if (data.categories.length > 0) {
        await database.categories.bulkPut(data.categories);
      }
      if (data.rawEvents.length > 0) {
        await database.rawEvents.bulkPut(data.rawEvents);
      }
      if (data.transactions.length > 0) {
        await database.transactions.bulkPut(data.transactions);
      }
      if (data.budgets.length > 0) {
        await database.budgets.bulkPut(data.budgets);
      }
      if (data.appSettings.length > 0) {
        await database.appSettings.bulkPut(data.appSettings);
      }
      if (data.customPages.length > 0) {
        await database.customPages.bulkPut(data.customPages);
      }
      if (data.importMappingRules && data.importMappingRules.length > 0) {
        await database.importMappingRules.bulkPut(data.importMappingRules);
      }
    },
  );

  return summarizeBackupCounts(validated);
}
