/** JSON バックアップ復元時の各テーブル厳格バリデーション・プロトタイプ汚染防御モジュール */

import {
  FORBIDDEN_OBJECT_KEYS,
  isSafePlainRecord,
} from "@ankred/toolkit-dev/security";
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

/** プロトタイプ汚染キーを含まないプレーンなオブジェクトレコードかどうかを判定する */
export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return isSafePlainRecord(value);
}

function stripDangerousKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousKeysDeep(item));
  }
  if (value && typeof value === "object") {
    const clean: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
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
    const id = assertNonEmptyString(
      entry["id"],
      `accountCategories[${idx}].id`,
    );
    const name = assertNonEmptyString(
      entry["name"],
      `accountCategories[${idx}].name`,
    );
    const rawIcon = entry["icon"];
    const rawSortOrder = entry["sortOrder"];
    return {
      id,
      name,
      icon:
        typeof rawIcon === "string" && rawIcon.trim().length > 0
          ? rawIcon.trim()
          : "account_balance_wallet",
      showBalance: entry["showBalance"] !== false,
      includeInTotalAssets: entry["includeInTotalAssets"] !== false,
      includeInSpendable: entry["includeInSpendable"] !== false,
      sortOrder:
        typeof rawSortOrder === "number" && Number.isFinite(rawSortOrder)
          ? rawSortOrder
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
    const id = assertNonEmptyString(entry["id"], `accounts[${idx}].id`);
    const name = assertNonEmptyString(entry["name"], `accounts[${idx}].name`);
    const rawCategoryId = assertNonEmptyString(
      entry["categoryId"],
      `accounts[${idx}].categoryId`,
    );
    const categoryId = validCategoryIds.has(rawCategoryId)
      ? rawCategoryId
      : fallbackCategoryId;
    const rawLinkBehavior = entry["linkBehavior"];
    const linkBehavior: AccountLinkBehavior =
      typeof rawLinkBehavior === "string" &&
      VALID_ACCOUNT_LINK_BEHAVIORS.has(rawLinkBehavior as AccountLinkBehavior)
        ? (rawLinkBehavior as AccountLinkBehavior)
        : "none";
    const linkedAccountId = parseNullableTrimmedString(
      entry["linkedAccountId"],
    );
    const initialBalance = assertSafeMoneyAmount(
      entry["initialBalance"],
      `accounts[${idx}].initialBalance`,
    );
    const rawSortOrder = entry["sortOrder"];
    const sortOrder =
      typeof rawSortOrder === "number" && Number.isFinite(rawSortOrder)
        ? rawSortOrder
        : idx;
    const now = new Date().toISOString();
    const rawColor = entry["color"];
    const rawIcon = entry["icon"];
    const rawCreatedAt = entry["createdAt"];
    const rawUpdatedAt = entry["updatedAt"];
    return {
      id,
      name,
      categoryId,
      linkedAccountId,
      linkBehavior,
      initialBalance,
      color: typeof rawColor === "string" ? rawColor : undefined,
      icon: typeof rawIcon === "string" ? rawIcon : undefined,
      sortOrder,
      archived: Boolean(entry["archived"]),
      createdAt: typeof rawCreatedAt === "string" ? rawCreatedAt : now,
      updatedAt: typeof rawUpdatedAt === "string" ? rawUpdatedAt : now,
    };
  });
}

function parseNullableTrimmedString(value: unknown): string | null {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return null;
}

function parseNullableOrOptionalString(
  value: unknown,
): string | null | undefined {
  if (value === null) {
    return null;
  }
  return typeof value === "string" ? value : undefined;
}

function parseOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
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
    const id = assertNonEmptyString(entry["id"], `categories[${idx}].id`);
    const name = assertNonEmptyString(entry["name"], `categories[${idx}].name`);
    const rawKind = entry["kind"];
    if (
      typeof rawKind !== "string" ||
      !VALID_CATEGORY_KINDS.has(rawKind as CategoryKind)
    ) {
      throw new Error(`categories[${idx}].kind が不正です。`);
    }
    const parentId = parseNullableTrimmedString(entry["parentId"]);
    const rawColor = entry["color"];
    const rawIcon = entry["icon"];
    const rawSortOrder = entry["sortOrder"];
    return {
      id,
      name,
      kind: rawKind as CategoryKind,
      parentId,
      color: typeof rawColor === "string" ? rawColor : "#90a4ae",
      icon: typeof rawIcon === "string" ? rawIcon : "category",
      sortOrder:
        typeof rawSortOrder === "number" && Number.isFinite(rawSortOrder)
          ? rawSortOrder
          : idx,
      archived: Boolean(entry["archived"]),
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
    const id = assertNonEmptyString(entry["id"], `rawEvents[${idx}].id`);
    const rawSource = entry["source"];
    if (
      typeof rawSource !== "string" ||
      !VALID_RAW_SOURCES.has(rawSource as RawEventSource)
    ) {
      throw new Error(`rawEvents[${idx}].source が不正です。`);
    }
    const occurredDate = assertNonEmptyString(
      entry["occurredDate"],
      `rawEvents[${idx}].occurredDate`,
    );
    if (!ISO_DATE_PATTERN.test(occurredDate)) {
      throw new Error(`rawEvents[${idx}].occurredDate の日付形式が不正です。`);
    }
    const amount = assertSafeMoneyAmount(
      entry["amount"],
      `rawEvents[${idx}].amount`,
    );
    const rawPayload = entry["payload"];
    const safePayload = isPlainRecord(rawPayload)
      ? (stripDangerousKeysDeep(rawPayload) as RawEvent["payload"])
      : {};
    const rawExternalId = entry["externalId"];
    const rawImportedAt = entry["importedAt"];
    const rawDescription = entry["description"];
    const rawPayee = entry["payee"];
    return {
      id,
      source: rawSource as RawEventSource,
      externalId:
        typeof rawExternalId === "string" && rawExternalId.length > 0
          ? rawExternalId
          : null,
      importedAt:
        typeof rawImportedAt === "string"
          ? rawImportedAt
          : new Date().toISOString(),
      occurredDate,
      amount,
      description: typeof rawDescription === "string" ? rawDescription : "",
      payee: typeof rawPayee === "string" ? rawPayee : undefined,
      accountId: parseNullableOrOptionalString(entry["accountId"]),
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
    const id = assertNonEmptyString(entry["id"], `transactions[${idx}].id`);
    const date = assertNonEmptyString(
      entry["date"],
      `transactions[${idx}].date`,
    );
    if (!ISO_DATE_PATTERN.test(date)) {
      throw new Error(`transactions[${idx}].date の日付形式が不正です。`);
    }
    const rawType = entry["type"];
    if (
      typeof rawType !== "string" ||
      !VALID_TRANSACTION_TYPES.has(rawType as TransactionType)
    ) {
      throw new Error(`transactions[${idx}].type が不正です。`);
    }
    const amount = Math.abs(
      assertSafeMoneyAmount(entry["amount"], `transactions[${idx}].amount`),
    );
    const rawAccountId = entry["accountId"];
    const accountId =
      rawAccountId === null
        ? null
        : assertNonEmptyString(rawAccountId, `transactions[${idx}].accountId`);
    const rawIds = entry["rawEventIds"];
    const rawEventIds = Array.isArray(rawIds)
      ? rawIds.filter((item): item is string => typeof item === "string")
      : [];
    const now = new Date().toISOString();
    const rawReconcilKind = entry["reconciliationKind"];
    const reconciliationKind =
      rawReconcilKind === "transfer_chain" ||
      rawReconcilKind === "duplicate" ||
      rawReconcilKind === "manual"
        ? rawReconcilKind
        : undefined;
    const rawReconcilMeta = entry["reconciliationMeta"];
    const reconciliationMeta = isPlainRecord(rawReconcilMeta)
      ? (stripDangerousKeysDeep(
          rawReconcilMeta,
        ) as TransactionReconciliationMeta)
      : undefined;
    const rawCategoryId = entry["categoryId"];
    const rawSubCategory = entry["subCategory"];
    const rawPayee = entry["payee"];
    const rawDescription = entry["description"];
    const rawCreatedAt = entry["createdAt"];
    const rawUpdatedAt = entry["updatedAt"];

    return {
      id,
      date,
      type: rawType as TransactionType,
      amount,
      accountId,
      toAccountId: parseNullableOrOptionalString(entry["toAccountId"]),
      categoryId: typeof rawCategoryId === "string" ? rawCategoryId : undefined,
      subCategory:
        typeof rawSubCategory === "string" ? rawSubCategory : undefined,
      payee: typeof rawPayee === "string" ? rawPayee : "",
      description: typeof rawDescription === "string" ? rawDescription : "",
      rawEventIds,
      reconciliationKind,
      reconciliationMeta,
      excludeFromSummary: parseOptionalBoolean(entry["excludeFromSummary"]),
      userEdited: parseOptionalBoolean(entry["userEdited"]),
      skipAutoReconcile: parseOptionalBoolean(entry["skipAutoReconcile"]),
      createdAt: typeof rawCreatedAt === "string" ? rawCreatedAt : now,
      updatedAt: typeof rawUpdatedAt === "string" ? rawUpdatedAt : now,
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
    const id = assertNonEmptyString(entry["id"], `budgets[${idx}].id`);
    const rawLimit = assertSafeMoneyAmount(
      entry["limitAmount"],
      `budgets[${idx}].limitAmount`,
    );
    if (rawLimit < 0) {
      throw new Error(
        `budgets[${idx}].limitAmount は 0 以上の数値である必要があります。`,
      );
    }
    const limitAmount = rawLimit;
    const rawCategoryId = entry["categoryId"];
    const rawYearMonth = entry["yearMonth"];
    return {
      id,
      categoryId: typeof rawCategoryId === "string" ? rawCategoryId : undefined,
      yearMonth: typeof rawYearMonth === "string" ? rawYearMonth : undefined,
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
    const rawPinIterations = entry["pinIterations"];
    const rawPinHash = entry["pinHash"];
    const rawPinSalt = entry["pinSalt"];
    if (
      rawPinIterations !== undefined &&
      !isValidPinIterations(rawPinIterations)
    ) {
      throw new Error(
        `appSettings[${idx}].pinIterations が許容範囲（${PIN_MIN_ITERATIONS.toLocaleString()}〜${PIN_MAX_ITERATIONS.toLocaleString()} の整数）外です。`,
      );
    }
    const hasAnyPinField =
      rawPinHash !== undefined ||
      rawPinSalt !== undefined ||
      rawPinIterations !== undefined;
    if (hasAnyPinField) {
      if (
        typeof rawPinHash !== "string" ||
        rawPinHash.length === 0 ||
        typeof rawPinSalt !== "string" ||
        rawPinSalt.length === 0 ||
        !isValidPinIterations(rawPinIterations)
      ) {
        throw new Error(
          `appSettings[${idx}] の PIN 設定（pinHash / pinSalt / pinIterations）が不完全または不正です。`,
        );
      }
    }
    return sanitizeAppSettings(entry, customPages, now);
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
      entry["id"],
      `customPages[${pageIdx}].widgets[${wIdx}].id`,
    );
    const rawSpan = entry["span"];
    const span: MarkdownWidgetSpan =
      typeof rawSpan === "string" &&
      VALID_WIDGET_SPANS.has(rawSpan as MarkdownWidgetSpan)
        ? (rawSpan as MarkdownWidgetSpan)
        : "half";
    const rawTitle = entry["title"];
    const rawMarkdown = entry["markdown"];
    const rawSortOrder = entry["sortOrder"];
    const rawEnabled = entry["enabled"];
    return {
      id,
      title: typeof rawTitle === "string" ? rawTitle : "",
      span,
      markdown: typeof rawMarkdown === "string" ? rawMarkdown : "",
      sortOrder:
        typeof rawSortOrder === "number" && Number.isFinite(rawSortOrder)
          ? rawSortOrder
          : wIdx,
      enabled: typeof rawEnabled === "boolean" ? rawEnabled : true,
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
    const id = assertNonEmptyString(entry["id"], `customPages[${idx}].id`);
    const slug = assertNonEmptyString(
      entry["slug"],
      `customPages[${idx}].slug`,
    );
    const title = assertNonEmptyString(
      entry["title"],
      `customPages[${idx}].title`,
    );
    const widgets = validateMarkdownWidgets(entry["widgets"], idx);
    const rawIcon = entry["icon"];
    const rawSortOrder = entry["sortOrder"];
    const rawCreatedAt = entry["createdAt"];
    const rawUpdatedAt = entry["updatedAt"];
    return {
      id,
      slug,
      title,
      icon: typeof rawIcon === "string" ? rawIcon : "article",
      widgets,
      sortOrder:
        typeof rawSortOrder === "number" && Number.isFinite(rawSortOrder)
          ? rawSortOrder
          : idx,
      createdAt: typeof rawCreatedAt === "string" ? rawCreatedAt : now,
      updatedAt: typeof rawUpdatedAt === "string" ? rawUpdatedAt : now,
    };
  });
}

function validateSingleImportMappingRule(
  entry: unknown,
  idx: number,
  now: string,
): ImportMappingRule {
  if (!isPlainRecord(entry)) {
    throw new Error(`importMappingRules[${idx}] の形式が不正です。`);
  }
  const id = assertNonEmptyString(entry["id"], `importMappingRules[${idx}].id`);
  const sourceKey = assertNonEmptyString(
    entry["sourceKey"],
    `importMappingRules[${idx}].sourceKey`,
  );
  const rawKind = entry["kind"];
  if (rawKind !== "account" && rawKind !== "category") {
    throw new Error(`importMappingRules[${idx}].kind が不正です。`);
  }
  const targetId = parseNullableOrOptionalString(entry["targetId"]);
  const rawIcon = entry["icon"];
  const rawColor = entry["color"];
  const rawUpdatedAt = entry["updatedAt"];
  const icon = typeof rawIcon === "string" ? rawIcon : undefined;
  const color = typeof rawColor === "string" ? rawColor : undefined;
  const updatedAt = typeof rawUpdatedAt === "string" ? rawUpdatedAt : now;
  const rawAction = entry["action"];

  if (rawKind === "account") {
    if (
      rawAction !== "create" &&
      rawAction !== "merge" &&
      rawAction !== "unlinked"
    ) {
      throw new Error(`importMappingRules[${idx}].action が不正です。`);
    }
    const accountCategoryId =
      parseNullableTrimmedString(entry["accountCategoryId"]) ?? undefined;
    return {
      id,
      kind: "account",
      sourceKey,
      action: rawAction,
      targetId,
      accountCategoryId,
      icon,
      color,
      updatedAt,
    };
  }

  if (
    rawAction !== "merge" &&
    rawAction !== "custom_name" &&
    rawAction !== "uncategorized"
  ) {
    throw new Error(`importMappingRules[${idx}].action が不正です。`);
  }
  const rawCategoryKind = entry["categoryKind"];
  const categoryKind =
    rawCategoryKind === "expense" || rawCategoryKind === "income"
      ? rawCategoryKind
      : undefined;
  const customCategoryName =
    parseNullableTrimmedString(entry["customCategoryName"]) ?? undefined;
  return {
    id,
    kind: "category",
    sourceKey,
    categoryKind,
    action: rawAction,
    targetId,
    customCategoryName,
    icon,
    color,
    updatedAt,
  };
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
  return rawList.map((entry, idx) =>
    validateSingleImportMappingRule(entry, idx, now),
  );
}
