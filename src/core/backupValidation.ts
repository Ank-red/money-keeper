/**
 * JSON バックアップ復元時の各テーブル厳格バリデーション・プロトタイプ汚染防御モジュール
 */

import {
  createDefaultAccountCategories,
  createDefaultAppSettings,
  createDefaultCustomPages,
  sanitizeAppSettings,
} from "./db.ts";
import {
  isValidPinIterations,
  PIN_MAX_ITERATIONS,
  PIN_MIN_ITERATIONS,
} from "./pinLock.ts";
import type {
  Account,
  AccountCategory,
  AccountLinkBehavior,
  AppSettings,
  Budget,
  Category,
  CategoryKind,
  CustomPage,
  ImportMappingRule,
  MarkdownWidget,
  MarkdownWidgetSpan,
  RawEvent,
  RawEventSource,
  Transaction,
  TransactionReconciliationMeta,
  TransactionType,
} from "./types.ts";
import { DEFAULT_ACCOUNT_CATEGORY_IDS } from "./types.ts";

/** 金額・残高・予算上限の安全許容絶対値上限（1 兆円） */
export const MAX_SAFE_MONEY_AMOUNT = 1_000_000_000_000;

const VALID_ACCOUNT_LINK_BEHAVIORS = new Set<AccountLinkBehavior>([
  "none",
  "merge_detail",
  "auto_transfer",
]);
const VALID_CATEGORY_KINDS = new Set<CategoryKind>(["expense", "income"]);
const VALID_RAW_SOURCES = new Set<RawEventSource>([
  "manual",
  "moneyforward-csv",
  "csv",
  "email",
  "api",
  "octopus",
  "felica",
  "ocr",
  "mobiry",
]);
const VALID_TRANSACTION_TYPES = new Set<TransactionType>([
  "expense",
  "income",
  "transfer",
]);
const VALID_WIDGET_SPANS = new Set<MarkdownWidgetSpan>([
  "third",
  "half",
  "full",
]);

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** プロトタイプ汚染キーを含まないプレーンなオブジェクトレコードかどうかを判定する */
export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) {
      return false;
    }
  }
  return true;
}

function stripDangerousKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousKeysDeep(item));
  }
  if (value && typeof value === "object") {
    const clean: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(key)) {
        continue;
      }
      clean[key] = stripDangerousKeysDeep(val);
    }
    return clean;
  }
  return value;
}

function assertNonEmptyString(val: unknown, label: string): string {
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new Error(`${label} が不正です（非空文字列が必要です）。`);
  }
  return val;
}

function assertFiniteNumber(val: unknown, label: string): number {
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new Error(`${label} が不正です（有限数値が必要です）。`);
  }
  return val;
}

function assertSafeMoneyAmount(val: unknown, label: string): number {
  const num = assertFiniteNumber(val, label);
  if (Math.abs(num) > MAX_SAFE_MONEY_AMOUNT) {
    throw new Error(
      `${label} が許容上限（±${MAX_SAFE_MONEY_AMOUNT.toLocaleString()}）を超えています。`,
    );
  }
  return num;
}

/** バックアップ内の口座カテゴリ配列を検証・正規化する（未定義・空配列時は既定一覧を返す） */
export function validateAccountCategories(rawList: unknown): AccountCategory[] {
  if (rawList === undefined) {
    return createDefaultAccountCategories();
  }
  if (!Array.isArray(rawList)) {
    throw new Error("accountCategories テーブルが配列ではありません。");
  }
  if (rawList.length === 0) {
    return createDefaultAccountCategories();
  }
  return rawList.map((entry, idx) => {
    if (!isPlainRecord(entry)) {
      throw new Error(`accountCategories[${idx}] の形式が不正です。`);
    }
    const id = assertNonEmptyString(entry.id, `accountCategories[${idx}].id`);
    const name = assertNonEmptyString(
      entry.name,
      `accountCategories[${idx}].name`,
    );
    return {
      id,
      name,
      icon:
        typeof entry.icon === "string" && entry.icon.trim().length > 0
          ? entry.icon.trim()
          : "account_balance_wallet",
      showBalance: entry.showBalance !== false,
      includeInTotalAssets: entry.includeInTotalAssets !== false,
      includeInSpendable: entry.includeInSpendable !== false,
      sortOrder:
        typeof entry.sortOrder === "number" && Number.isFinite(entry.sortOrder)
          ? entry.sortOrder
          : idx,
    };
  });
}

/** バックアップ内の口座配列を検証・正規化する */
export function validateAccounts(
  rawList: unknown,
  validCategoryIds: ReadonlySet<string>,
): Account[] {
  if (!Array.isArray(rawList)) {
    throw new Error("accounts テーブルが配列ではありません。");
  }
  if (rawList.length === 0) {
    throw new Error(
      "accounts テーブルが空（0 件）のバックアップは復元できません。",
    );
  }
  const fallbackCategoryId =
    validCategoryIds.values().next().value ??
    DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash;
  return rawList.map((entry, idx) => {
    if (!isPlainRecord(entry)) {
      throw new Error(`accounts[${idx}] の形式が不正です。`);
    }
    const id = assertNonEmptyString(entry.id, `accounts[${idx}].id`);
    const name = assertNonEmptyString(entry.name, `accounts[${idx}].name`);
    const rawCategoryId = assertNonEmptyString(
      entry.categoryId,
      `accounts[${idx}].categoryId`,
    );
    const categoryId = validCategoryIds.has(rawCategoryId)
      ? rawCategoryId
      : fallbackCategoryId;
    const linkBehavior: AccountLinkBehavior =
      typeof entry.linkBehavior === "string" &&
      VALID_ACCOUNT_LINK_BEHAVIORS.has(
        entry.linkBehavior as AccountLinkBehavior,
      )
        ? (entry.linkBehavior as AccountLinkBehavior)
        : "none";
    const linkedAccountId =
      entry.linkedAccountId === null
        ? null
        : typeof entry.linkedAccountId === "string" &&
            entry.linkedAccountId.trim().length > 0
          ? entry.linkedAccountId.trim()
          : null;
    const initialBalance = assertSafeMoneyAmount(
      entry.initialBalance,
      `accounts[${idx}].initialBalance`,
    );
    const sortOrder =
      typeof entry.sortOrder === "number" && Number.isFinite(entry.sortOrder)
        ? entry.sortOrder
        : idx;
    const now = new Date().toISOString();
    return {
      id,
      name,
      categoryId,
      linkedAccountId,
      linkBehavior,
      initialBalance,
      color: typeof entry.color === "string" ? entry.color : undefined,
      icon: typeof entry.icon === "string" ? entry.icon : undefined,
      sortOrder,
      archived: Boolean(entry.archived),
      createdAt: typeof entry.createdAt === "string" ? entry.createdAt : now,
      updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : now,
    };
  });
}

/** バックアップ内の取引カテゴリ配列を検証・正規化する */
export function validateCategories(rawList: unknown): Category[] {
  if (!Array.isArray(rawList)) {
    throw new Error("categories テーブルが配列ではありません。");
  }
  return rawList.map((entry, idx) => {
    if (!isPlainRecord(entry)) {
      throw new Error(`categories[${idx}] の形式が不正です。`);
    }
    const id = assertNonEmptyString(entry.id, `categories[${idx}].id`);
    const name = assertNonEmptyString(entry.name, `categories[${idx}].name`);
    if (
      typeof entry.kind !== "string" ||
      !VALID_CATEGORY_KINDS.has(entry.kind as CategoryKind)
    ) {
      throw new Error(`categories[${idx}].kind が不正です。`);
    }
    const parentId =
      entry.parentId === null
        ? null
        : typeof entry.parentId === "string" && entry.parentId.trim().length > 0
          ? entry.parentId.trim()
          : null;
    return {
      id,
      name,
      kind: entry.kind as CategoryKind,
      parentId,
      color: typeof entry.color === "string" ? entry.color : "#90a4ae",
      icon: typeof entry.icon === "string" ? entry.icon : "category",
      sortOrder:
        typeof entry.sortOrder === "number" && Number.isFinite(entry.sortOrder)
          ? entry.sortOrder
          : idx,
      archived: Boolean(entry.archived),
    };
  });
}

/** バックアップ内の生ログ（RawEvent）配列を検証・サニタイズする */
export function validateRawEvents(rawList: unknown): RawEvent[] {
  if (!Array.isArray(rawList)) {
    throw new Error("rawEvents テーブルが配列ではありません。");
  }
  return rawList.map((entry, idx) => {
    if (!isPlainRecord(entry)) {
      throw new Error(`rawEvents[${idx}] の形式が不正です。`);
    }
    const id = assertNonEmptyString(entry.id, `rawEvents[${idx}].id`);
    if (
      typeof entry.source !== "string" ||
      !VALID_RAW_SOURCES.has(entry.source as RawEventSource)
    ) {
      throw new Error(`rawEvents[${idx}].source が不正です。`);
    }
    const occurredDate = assertNonEmptyString(
      entry.occurredDate,
      `rawEvents[${idx}].occurredDate`,
    );
    if (!ISO_DATE_PATTERN.test(occurredDate)) {
      throw new Error(`rawEvents[${idx}].occurredDate の日付形式が不正です。`);
    }
    const amount = assertSafeMoneyAmount(
      entry.amount,
      `rawEvents[${idx}].amount`,
    );
    const safePayload = isPlainRecord(entry.payload)
      ? (stripDangerousKeysDeep(entry.payload) as Record<string, unknown>)
      : {};
    return {
      id,
      source: entry.source as RawEventSource,
      externalId:
        typeof entry.externalId === "string" && entry.externalId.length > 0
          ? entry.externalId
          : null,
      importedAt:
        typeof entry.importedAt === "string"
          ? entry.importedAt
          : new Date().toISOString(),
      occurredDate,
      amount,
      description:
        typeof entry.description === "string" ? entry.description : "",
      payee: typeof entry.payee === "string" ? entry.payee : undefined,
      accountId:
        entry.accountId === null
          ? null
          : typeof entry.accountId === "string"
            ? entry.accountId
            : undefined,
      payload: safePayload,
    };
  });
}

/** バックアップ内の統合済み取引（Transaction）配列を検証・サニタイズする */
export function validateTransactions(rawList: unknown): Transaction[] {
  if (!Array.isArray(rawList)) {
    throw new Error("transactions テーブルが配列ではありません。");
  }
  return rawList.map((entry, idx) => {
    if (!isPlainRecord(entry)) {
      throw new Error(`transactions[${idx}] の形式が不正です。`);
    }
    const id = assertNonEmptyString(entry.id, `transactions[${idx}].id`);
    const date = assertNonEmptyString(entry.date, `transactions[${idx}].date`);
    if (!ISO_DATE_PATTERN.test(date)) {
      throw new Error(`transactions[${idx}].date の日付形式が不正です。`);
    }
    if (
      typeof entry.type !== "string" ||
      !VALID_TRANSACTION_TYPES.has(entry.type as TransactionType)
    ) {
      throw new Error(`transactions[${idx}].type が不正です。`);
    }
    const amount = Math.abs(
      assertSafeMoneyAmount(entry.amount, `transactions[${idx}].amount`),
    );
    const accountId =
      entry.accountId === null
        ? null
        : assertNonEmptyString(
            entry.accountId,
            `transactions[${idx}].accountId`,
          );
    const rawEventIds = Array.isArray(entry.rawEventIds)
      ? entry.rawEventIds.filter(
          (item): item is string => typeof item === "string",
        )
      : [];
    const now = new Date().toISOString();
    const reconciliationKind =
      entry.reconciliationKind === "transfer_chain" ||
      entry.reconciliationKind === "duplicate" ||
      entry.reconciliationKind === "manual"
        ? entry.reconciliationKind
        : undefined;
    const reconciliationMeta = isPlainRecord(entry.reconciliationMeta)
      ? (stripDangerousKeysDeep(
          entry.reconciliationMeta,
        ) as TransactionReconciliationMeta)
      : undefined;

    return {
      id,
      date,
      type: entry.type as TransactionType,
      amount,
      accountId,
      toAccountId:
        entry.toAccountId === null
          ? null
          : typeof entry.toAccountId === "string"
            ? entry.toAccountId
            : undefined,
      categoryId:
        typeof entry.categoryId === "string" ? entry.categoryId : undefined,
      subCategory:
        typeof entry.subCategory === "string" ? entry.subCategory : undefined,
      payee: typeof entry.payee === "string" ? entry.payee : "",
      description:
        typeof entry.description === "string" ? entry.description : "",
      rawEventIds,
      reconciliationKind,
      reconciliationMeta,
      excludeFromSummary:
        typeof entry.excludeFromSummary === "boolean"
          ? entry.excludeFromSummary
          : undefined,
      userEdited:
        typeof entry.userEdited === "boolean" ? entry.userEdited : undefined,
      skipAutoReconcile:
        typeof entry.skipAutoReconcile === "boolean"
          ? entry.skipAutoReconcile
          : undefined,
      createdAt: typeof entry.createdAt === "string" ? entry.createdAt : now,
      updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : now,
    };
  });
}

/** バックアップ内の予算配列を検証・正規化する */
export function validateBudgets(rawList: unknown): Budget[] {
  if (rawList === undefined) {
    return [];
  }
  if (!Array.isArray(rawList)) {
    throw new Error("budgets テーブルが配列ではありません。");
  }
  return rawList.map((entry, idx) => {
    if (!isPlainRecord(entry)) {
      throw new Error(`budgets[${idx}] の形式が不正です。`);
    }
    const id = assertNonEmptyString(entry.id, `budgets[${idx}].id`);
    const rawLimit = assertSafeMoneyAmount(
      entry.limitAmount,
      `budgets[${idx}].limitAmount`,
    );
    if (rawLimit < 0) {
      throw new Error(
        `budgets[${idx}].limitAmount は 0 以上の数値である必要があります。`,
      );
    }
    const limitAmount = rawLimit;
    return {
      id,
      categoryId:
        typeof entry.categoryId === "string" ? entry.categoryId : undefined,
      yearMonth:
        typeof entry.yearMonth === "string" ? entry.yearMonth : undefined,
      limitAmount,
    };
  });
}

/** バックアップ内のアプリ設定配列を検証・サニタイズする */
export function validateAppSettings(
  rawList: unknown,
  customPages: readonly CustomPage[],
  now: string,
): AppSettings[] {
  if (rawList === undefined) {
    return [createDefaultAppSettings(now, customPages)];
  }
  if (!Array.isArray(rawList)) {
    throw new Error("appSettings テーブルが配列ではありません。");
  }
  if (rawList.length === 0) {
    return [createDefaultAppSettings(now, customPages)];
  }
  return rawList.map((entry, idx) => {
    if (!isPlainRecord(entry)) {
      throw new Error(`appSettings[${idx}] の形式が不正です。`);
    }
    if (
      entry.pinIterations !== undefined &&
      !isValidPinIterations(entry.pinIterations)
    ) {
      throw new Error(
        `appSettings[${idx}].pinIterations が許容範囲（${PIN_MIN_ITERATIONS.toLocaleString()}〜${PIN_MAX_ITERATIONS.toLocaleString()} の整数）外です。`,
      );
    }
    const hasAnyPinField =
      entry.pinHash !== undefined ||
      entry.pinSalt !== undefined ||
      entry.pinIterations !== undefined;
    if (hasAnyPinField) {
      if (
        typeof entry.pinHash !== "string" ||
        entry.pinHash.length === 0 ||
        typeof entry.pinSalt !== "string" ||
        entry.pinSalt.length === 0 ||
        !isValidPinIterations(entry.pinIterations)
      ) {
        throw new Error(
          `appSettings[${idx}] の PIN 設定（pinHash / pinSalt / pinIterations）が不完全または不正です。`,
        );
      }
    }
    return sanitizeAppSettings(entry as Partial<AppSettings>, customPages, now);
  });
}

function validateMarkdownWidgets(
  rawList: unknown,
  pageIdx: number,
): MarkdownWidget[] {
  if (!Array.isArray(rawList)) {
    throw new Error(`customPages[${pageIdx}].widgets が配列ではありません。`);
  }
  return rawList.map((entry, wIdx) => {
    if (!isPlainRecord(entry)) {
      throw new Error(
        `customPages[${pageIdx}].widgets[${wIdx}] の形式が不正です。`,
      );
    }
    const id = assertNonEmptyString(
      entry.id,
      `customPages[${pageIdx}].widgets[${wIdx}].id`,
    );
    const span: MarkdownWidgetSpan =
      typeof entry.span === "string" &&
      VALID_WIDGET_SPANS.has(entry.span as MarkdownWidgetSpan)
        ? (entry.span as MarkdownWidgetSpan)
        : "half";
    return {
      id,
      title: typeof entry.title === "string" ? entry.title : "",
      span,
      markdown: typeof entry.markdown === "string" ? entry.markdown : "",
      sortOrder:
        typeof entry.sortOrder === "number" && Number.isFinite(entry.sortOrder)
          ? entry.sortOrder
          : wIdx,
      enabled: typeof entry.enabled === "boolean" ? entry.enabled : true,
    };
  });
}

/** バックアップ内のカスタムページ配列を検証・正規化する */
export function validateCustomPages(
  rawList: unknown,
  now: string,
): CustomPage[] {
  if (rawList === undefined) {
    return createDefaultCustomPages(now);
  }
  if (!Array.isArray(rawList)) {
    throw new Error("customPages テーブルが配列ではありません。");
  }
  return rawList.map((entry, idx) => {
    if (!isPlainRecord(entry)) {
      throw new Error(`customPages[${idx}] の形式が不正です。`);
    }
    const id = assertNonEmptyString(entry.id, `customPages[${idx}].id`);
    const slug = assertNonEmptyString(entry.slug, `customPages[${idx}].slug`);
    const title = assertNonEmptyString(
      entry.title,
      `customPages[${idx}].title`,
    );
    const widgets = validateMarkdownWidgets(entry.widgets, idx);
    return {
      id,
      slug,
      title,
      icon: typeof entry.icon === "string" ? entry.icon : "article",
      widgets,
      sortOrder:
        typeof entry.sortOrder === "number" && Number.isFinite(entry.sortOrder)
          ? entry.sortOrder
          : idx,
      createdAt: typeof entry.createdAt === "string" ? entry.createdAt : now,
      updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : now,
    };
  });
}

/** バックアップ内のインポートマッピングルール配列を検証・正規化する */
export function validateImportMappingRules(
  rawList: unknown,
  now: string,
): ImportMappingRule[] {
  if (rawList === undefined) {
    return [];
  }
  if (!Array.isArray(rawList)) {
    throw new Error("importMappingRules テーブルが配列ではありません。");
  }
  return rawList.map((entry, idx) => {
    if (!isPlainRecord(entry)) {
      throw new Error(`importMappingRules[${idx}] の形式が不正です。`);
    }
    const id = assertNonEmptyString(entry.id, `importMappingRules[${idx}].id`);
    const sourceKey = assertNonEmptyString(
      entry.sourceKey,
      `importMappingRules[${idx}].sourceKey`,
    );
    const kind =
      entry.kind === "account" || entry.kind === "category" ? entry.kind : null;
    if (!kind) {
      throw new Error(`importMappingRules[${idx}].kind が不正です。`);
    }
    const targetId =
      entry.targetId === null
        ? null
        : typeof entry.targetId === "string"
          ? entry.targetId
          : undefined;
    const icon = typeof entry.icon === "string" ? entry.icon : undefined;
    const color = typeof entry.color === "string" ? entry.color : undefined;
    const updatedAt =
      typeof entry.updatedAt === "string" ? entry.updatedAt : now;
    if (kind === "account") {
      if (
        entry.action !== "create" &&
        entry.action !== "merge" &&
        entry.action !== "unlinked"
      ) {
        throw new Error(`importMappingRules[${idx}].action が不正です。`);
      }
      const accountCategoryId =
        typeof entry.accountCategoryId === "string" &&
        entry.accountCategoryId.trim().length > 0
          ? entry.accountCategoryId.trim()
          : undefined;
      return {
        id,
        kind: "account" as const,
        sourceKey,
        action: entry.action,
        targetId,
        accountCategoryId,
        icon,
        color,
        updatedAt,
      };
    }
    if (
      entry.action !== "merge" &&
      entry.action !== "custom_name" &&
      entry.action !== "uncategorized"
    ) {
      throw new Error(`importMappingRules[${idx}].action が不正です。`);
    }
    const categoryKind =
      entry.categoryKind === "expense" || entry.categoryKind === "income"
        ? entry.categoryKind
        : undefined;
    const customCategoryName =
      typeof entry.customCategoryName === "string" &&
      entry.customCategoryName.trim().length > 0
        ? entry.customCategoryName.trim()
        : undefined;
    return {
      id,
      kind: "category" as const,
      sourceKey,
      categoryKind,
      action: entry.action,
      targetId,
      customCategoryName,
      icon,
      color,
      updatedAt,
    };
  });
}
