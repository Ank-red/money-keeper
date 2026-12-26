/**
 * CSV インポート時の口座・カテゴリマッピング推定およびルール適用モジュール
 *
 * 保有金融機関名・`大項目 > 中項目` から新規作成（文字列指定・同名自動合流）／既存マージ／口座なし・未分類の初期案を推定し、
 * IndexedDB に永続化された `ImportMappingRule` を 2 回目以降やフォルダ同期で自動適用する。
 */

import type {
  Account,
  AccountMappingAction,
  AccountMappingRule,
  Category,
  CategoryKind,
  CategoryMappingAction,
  CategoryMappingRule,
  ImportMappingRule,
  RawEvent,
} from "./types.ts";
import { DEFAULT_ACCOUNT_CATEGORY_IDS } from "./types.ts";

/** 口座マッピングの確認ドラフト（UI 表示・編集用） */
export interface AccountMappingDraft {
  /** CSV 側の元名称（保有金融機関） */
  sourceKey: string;
  /** CSV 内の出現行数 */
  count: number;
  /** 保存済みルールにより自動解決されたか */
  isKnownRule: boolean;
  /** 選択中の割り当て方式 */
  action: AccountMappingAction;
  /** `merge` 時の既存口座 ID（`unlinked` 時は `null`） */
  targetId: string | null;
  /** `create` 時の口座カテゴリ ID */
  accountCategoryId: string;
  /** `create` 時のアイコン */
  icon: string;
}

/** カテゴリマッピングの確認ドラフト（UI 表示・編集用） */
export interface CategoryMappingDraft {
  /** CSV 側の元名称（`大項目 > 中項目` または `大項目`） */
  sourceKey: string;
  /** CSV 側の大項目 */
  majorCategory: string;
  /** CSV 側の中項目（空・未分類・大項目と同名時は空文字） */
  minorCategory: string;
  /** 収支区分 */
  categoryKind: CategoryKind;
  /** CSV 内の出現行数 */
  count: number;
  /** 保存済みルールにより自動解決されたか */
  isKnownRule: boolean;
  /** 選択中の割り当て方式 */
  action: CategoryMappingAction;
  /** `merge` 時の既存カテゴリ ID */
  targetId: string | null;
  /** `custom_name` 時の指定カテゴリ名（`/` 区切りで親子指定可・同名既存は自動合流） */
  customCategoryName: string;
  /** 新規作成時の表示色 */
  color: string;
  /** 新規作成時のアイコン */
  icon: string;
}

/** マッピング用キーの正規化（NFKC + 前後空白除去 + 小文字化） */
export function normalizeMappingKey(raw: string): string {
  return raw.normalize("NFKC").trim().toLowerCase();
}

/** CSV の大項目・中項目からマッピング用の `sourceKey` を構築する */
export function buildCsvCategorySourceKey(
  majorCategory: string,
  minorCategory?: string,
): string {
  const major = majorCategory.normalize("NFKC").trim();
  const minor = (minorCategory ?? "").normalize("NFKC").trim();
  if (!major) {
    return "";
  }
  if (!minor || minor === "未分類" || minor === major) {
    return major;
  }
  return `${major} > ${minor}`;
}

function pickNormalizedPayloadText(
  primary: unknown,
  secondary: unknown,
): string {
  if (typeof primary === "string") {
    return primary.normalize("NFKC").trim();
  }
  if (typeof secondary === "string") {
    return secondary.normalize("NFKC").trim();
  }
  return "";
}

/** `RawEvent` から CSV カテゴリマッピングキー（`大項目 > 中項目`）を抽出する */
function extractCsvCategorySourceKeyFromEvent(ev: RawEvent): {
  sourceKey: string;
  majorCategory: string;
  minorCategory: string;
} | null {
  const rawMajor = pickNormalizedPayloadText(
    ev.payload.majorCategory,
    ev.payload.categoryHint,
  );
  if (!rawMajor) {
    return null;
  }
  const rawMinor = pickNormalizedPayloadText(
    ev.payload.minorCategory,
    ev.payload.rawMinorCategory,
  );
  const effectiveMinor =
    rawMinor && rawMinor !== "未分類" && rawMinor !== rawMajor ? rawMinor : "";
  const sourceKey = buildCsvCategorySourceKey(rawMajor, effectiveMinor);
  return {
    sourceKey,
    majorCategory: rawMajor,
    minorCategory: effectiveMinor,
  };
}

/**
 * 文字列指定のカテゴリ名（例: `"食費"` または `"食費 / 外食"`・`"収入 > 給与"`）を親・子へ分解する
 */
export function parseCategoryNameSpec(raw: string): {
  parentName: string | null;
  name: string;
} | null {
  const trimmed = raw.normalize("NFKC").trim();
  if (!trimmed) {
    return null;
  }
  const parts = trimmed
    .split(/\s*[/>＞／]\s*/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) {
    return null;
  }
  if (parts.length === 1) {
    return { parentName: null, name: parts[0] };
  }
  return {
    parentName: parts[0],
    name: parts.slice(1).join(" / "),
  };
}

/** 口座マッピングルールの固定 ID を生成する */
export function buildAccountMappingRuleId(sourceKey: string): string {
  return `account:${normalizeMappingKey(sourceKey)}`;
}

/** カテゴリマッピングルールの固定 ID を生成する */
export function buildCategoryMappingRuleId(
  sourceKey: string,
  categoryKind: CategoryKind,
): string {
  return `category:${categoryKind}:${normalizeMappingKey(sourceKey)}`;
}

/**
 * 口座名から初期選択を「口座に紐付けない（unlinked）」にすべきか判定する
 */
export function isUnlinkedInstitutionDefault(name: string): boolean {
  const trimmed = name.normalize("NFKC").trim();
  if (!trimmed) {
    return true;
  }
  if (trimmed === "なし" || trimmed === "-" || trimmed === "未設定") {
    return true;
  }
  if (trimmed.includes("【廃止") || trimmed.startsWith("廃止")) {
    return true;
  }
  return false;
}

/**
 * 大項目名から初期選択を「未分類（uncategorized）」にすべきか判定する
 */
export function isUncategorizedMajorCategoryDefault(name: string): boolean {
  const trimmed = name.normalize("NFKC").trim();
  if (!trimmed) {
    return true;
  }
  return (
    trimmed === "未分類" || trimmed === "振替" || trimmed === "現金・カード"
  );
}

interface InstitutionCategoryRule {
  readonly categoryId: string;
  readonly icon: string;
  readonly includes?: readonly string[];
  readonly exact?: readonly string[];
  readonly patterns?: readonly RegExp[];
}

const INSTITUTION_CATEGORY_RULES: readonly InstitutionCategoryRule[] = [
  {
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
    icon: "payments",
    includes: ["財布", "現金", "cash"],
  },
  {
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.passthrough,
    icon: "swap_horiz",
    includes: ["デビット", "debit"],
    exact: ["amazon", "amazon.co.jp", "アマゾン"],
  },
  {
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.emoney,
    icon: "contactless",
    includes: [
      "suica",
      "icoca",
      "pasmo",
      "pitapa",
      "nimoca",
      "kitaca",
      "manaca",
      "sugoca",
      "toica",
      "ゆめか",
      "kyash",
      "pay",
      "waon",
      "nanaco",
      "edy",
      "quicpay",
      "電子マネー",
      "mobiry",
    ],
    patterns: [/(?:^|[\s(（・/])iD(?:$|[\s)）決済・/])/, /\bid\b/i],
  },
  {
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.credit,
    icon: "credit_card",
    includes: ["カード", "card", "visa", "master", "jcb", "amex", "vpass"],
  },
  {
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.lockedSavings,
    icon: "savings",
    includes: ["定期", "積立", "nisa", "ideco", "証券"],
  },
];

function matchesInstitutionRule(
  rule: InstitutionCategoryRule,
  normalized: string,
  lower: string,
): boolean {
  if (rule.exact?.includes(lower)) return true;
  if (rule.includes?.some((kw) => lower.includes(kw))) return true;
  return rule.patterns?.some((re) => re.test(normalized)) ?? false;
}

/** 金融機関名から初期口座カテゴリ ID・アイコンを宣言的ルール表に基づき推定する */
export function inferAccountCategoryFromInstitutionName(name: string): {
  categoryId: string;
  icon: string;
} {
  const normalized = name.normalize("NFKC").trim();
  const lower = normalized.toLowerCase();

  for (const rule of INSTITUTION_CATEGORY_RULES) {
    if (matchesInstitutionRule(rule, normalized, lower)) {
      return { categoryId: rule.categoryId, icon: rule.icon };
    }
  }
  return {
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
    icon: "account_balance",
  };
}

/** カテゴリ自動生成用のパレットカラー一覧 */
const SUGGESTED_CATEGORY_COLORS = [
  "#e57373",
  "#ffb74d",
  "#64b5f6",
  "#4db6ac",
  "#ba68c8",
  "#81c784",
  "#a1887f",
  "#7986cb",
  "#4dd0e1",
  "#f06292",
  "#aed581",
  "#ffd54f",
] as const;

/** カテゴリ名から視認性の高い表示色を決定論的に選ぶ */
export function pickCategoryColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return SUGGESTED_CATEGORY_COLORS[hash % SUGGESTED_CATEGORY_COLORS.length];
}

function resolveSingleAccountMappingDraft(
  normKey: string,
  info: { display: string; count: number },
  maps: {
    accountByNormName: ReadonlyMap<string, Account>;
    accountById: ReadonlyMap<string, Account>;
    ruleByNormKey: ReadonlyMap<string, AccountMappingRule>;
  },
): AccountMappingDraft {
  const inferred = inferAccountCategoryFromInstitutionName(info.display);
  const saved = maps.ruleByNormKey.get(normKey);

  if (saved) {
    if (saved.action === "unlinked") {
      return {
        sourceKey: info.display,
        count: info.count,
        isKnownRule: true,
        action: "unlinked",
        targetId: null,
        accountCategoryId: saved.accountCategoryId ?? inferred.categoryId,
        icon: saved.icon ?? inferred.icon,
      };
    }
    if (
      (saved.action === "merge" || saved.action === "create") &&
      saved.targetId &&
      maps.accountById.has(saved.targetId)
    ) {
      return {
        sourceKey: info.display,
        count: info.count,
        isKnownRule: true,
        action: "merge",
        targetId: saved.targetId,
        accountCategoryId: saved.accountCategoryId ?? inferred.categoryId,
        icon: saved.icon ?? inferred.icon,
      };
    }
  }

  if (isUnlinkedInstitutionDefault(info.display)) {
    return {
      sourceKey: info.display,
      count: info.count,
      isKnownRule: false,
      action: "unlinked",
      targetId: null,
      accountCategoryId: inferred.categoryId,
      icon: inferred.icon,
    };
  }

  const matchedExisting = maps.accountByNormName.get(normKey);
  if (matchedExisting) {
    return {
      sourceKey: info.display,
      count: info.count,
      isKnownRule: false,
      action: "merge",
      targetId: matchedExisting.id,
      accountCategoryId: matchedExisting.categoryId,
      icon: matchedExisting.icon ?? inferred.icon,
    };
  }

  return {
    sourceKey: info.display,
    count: info.count,
    isKnownRule: false,
    action: "create",
    targetId: null,
    accountCategoryId: inferred.categoryId,
    icon: inferred.icon,
  };
}

/**
 * 取り込み予定の `RawEvent` 群から口座マッピングドラフト一覧を構築する
 */
export function buildAccountMappingDrafts(
  events: readonly RawEvent[],
  existingAccounts: readonly Account[],
  savedRules: readonly ImportMappingRule[],
): AccountMappingDraft[] {
  const counts = new Map<string, { display: string; count: number }>();
  for (const ev of events) {
    const rawHint =
      typeof ev.payload.accountNameHint === "string"
        ? ev.payload.accountNameHint.trim()
        : "";
    if (!rawHint) {
      continue;
    }
    const key = normalizeMappingKey(rawHint);
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key, { display: rawHint, count: 1 });
    }
  }

  const accountByNormName = new Map<string, Account>();
  const accountById = new Map<string, Account>();
  for (const acc of existingAccounts) {
    accountByNormName.set(normalizeMappingKey(acc.name), acc);
    accountById.set(acc.id, acc);
  }

  const ruleByNormKey = new Map<string, AccountMappingRule>();
  for (const rule of savedRules) {
    if (rule.kind === "account") {
      ruleByNormKey.set(normalizeMappingKey(rule.sourceKey), rule);
    }
  }

  const drafts: AccountMappingDraft[] = [];
  const maps = { accountByNormName, accountById, ruleByNormKey };
  for (const [normKey, info] of counts.entries()) {
    drafts.push(resolveSingleAccountMappingDraft(normKey, info, maps));
  }

  // 未知の口座を先頭、その後出現件数降順で並べる
  drafts.sort((a, b) => {
    if (a.isKnownRule !== b.isKnownRule) {
      return a.isKnownRule ? 1 : -1;
    }
    return b.count - a.count || a.sourceKey.localeCompare(b.sourceKey);
  });

  return drafts;
}

interface CategorySourceCountInfo {
  sourceKey: string;
  majorCategory: string;
  minorCategory: string;
  kind: CategoryKind;
  count: number;
}

interface ExistingCategoryLookup {
  categoryById: Map<string, Category>;
  topCategoryByNormKey: Map<string, Category>;
  childCategoryByNormKey: Map<string, Category>;
  ruleByNormKey: Map<string, CategoryMappingRule>;
}

function collectCategorySourceCounts(
  events: readonly RawEvent[],
): Map<string, CategorySourceCountInfo> {
  const counts = new Map<string, CategorySourceCountInfo>();
  for (const ev of events) {
    if (ev.payload.isTransfer === true || ev.payload.isTransferHint === true) {
      continue;
    }
    const extracted = extractCsvCategorySourceKeyFromEvent(ev);
    if (!extracted) continue;

    const kind: CategoryKind = ev.amount < 0 ? "expense" : "income";
    const normKey = `${kind}:${normalizeMappingKey(extracted.sourceKey)}`;
    const existing = counts.get(normKey);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(normKey, {
        sourceKey: extracted.sourceKey,
        majorCategory: extracted.majorCategory,
        minorCategory: extracted.minorCategory,
        kind,
        count: 1,
      });
    }
  }
  return counts;
}

function buildExistingCategoryLookup(
  existingCategories: readonly Category[],
  savedRules: readonly ImportMappingRule[],
): ExistingCategoryLookup {
  const categoryById = new Map<string, Category>();
  const topCategoryByNormKey = new Map<string, Category>();
  const childCategoryByNormKey = new Map<string, Category>();

  for (const cat of existingCategories) {
    categoryById.set(cat.id, cat);
  }
  for (const cat of existingCategories) {
    if (cat.archived) continue;
    if (!cat.parentId) {
      topCategoryByNormKey.set(
        `${cat.kind}:${normalizeMappingKey(cat.name)}`,
        cat,
      );
    } else {
      const parent = categoryById.get(cat.parentId);
      if (parent) {
        childCategoryByNormKey.set(
          `${cat.kind}:${normalizeMappingKey(parent.name)}>${normalizeMappingKey(cat.name)}`,
          cat,
        );
      }
    }
  }

  const ruleByNormKey = new Map<string, CategoryMappingRule>();
  for (const rule of savedRules) {
    if (rule.kind === "category" && rule.categoryKind) {
      ruleByNormKey.set(
        `${rule.categoryKind}:${normalizeMappingKey(rule.sourceKey)}`,
        rule,
      );
    }
  }
  return {
    categoryById,
    topCategoryByNormKey,
    childCategoryByNormKey,
    ruleByNormKey,
  };
}

function resolveSavedCategoryDraft(
  info: CategorySourceCountInfo,
  saved: CategoryMappingRule,
  categoryById: ReadonlyMap<string, Category>,
  defaults: { customName: string; color: string; icon: string },
): CategoryMappingDraft | null {
  const base = {
    sourceKey: info.sourceKey,
    majorCategory: info.majorCategory,
    minorCategory: info.minorCategory,
    categoryKind: info.kind,
    count: info.count,
    isKnownRule: true,
    color: saved.color ?? defaults.color,
    icon: saved.icon ?? defaults.icon,
  };

  if (saved.action === "uncategorized") {
    return {
      ...base,
      action: "uncategorized",
      targetId: null,
      customCategoryName: defaults.customName,
    };
  }
  if (
    saved.action === "merge" &&
    saved.targetId &&
    categoryById.has(saved.targetId)
  ) {
    return {
      ...base,
      action: "merge",
      targetId: saved.targetId,
      customCategoryName: saved.customCategoryName ?? defaults.customName,
    };
  }
  if (saved.action === "custom_name" && saved.customCategoryName) {
    if (saved.targetId && categoryById.has(saved.targetId)) {
      return {
        ...base,
        action: "merge",
        targetId: saved.targetId,
        customCategoryName: saved.customCategoryName,
      };
    }
    return {
      ...base,
      action: "custom_name",
      targetId: null,
      customCategoryName: saved.customCategoryName,
    };
  }
  return null;
}

function resolveSingleCategoryMappingDraft(
  normKey: string,
  info: CategorySourceCountInfo,
  lookup: ExistingCategoryLookup,
): CategoryMappingDraft {
  const defaultCustomName = info.minorCategory
    ? `${info.majorCategory} / ${info.minorCategory}`
    : info.majorCategory;
  const defaultColor = pickCategoryColor(info.majorCategory);
  const defaultIcon = info.kind === "income" ? "payments" : "category";
  const saved =
    lookup.ruleByNormKey.get(normKey) ??
    lookup.ruleByNormKey.get(
      `${info.kind}:${normalizeMappingKey(info.majorCategory)}`,
    );

  if (saved) {
    const resolvedSaved = resolveSavedCategoryDraft(
      info,
      saved,
      lookup.categoryById,
      {
        customName: defaultCustomName,
        color: defaultColor,
        icon: defaultIcon,
      },
    );
    if (resolvedSaved) return resolvedSaved;
  }

  const baseUnknown = {
    sourceKey: info.sourceKey,
    majorCategory: info.majorCategory,
    minorCategory: info.minorCategory,
    categoryKind: info.kind,
    count: info.count,
    isKnownRule: false,
  };

  if (isUncategorizedMajorCategoryDefault(info.majorCategory)) {
    return {
      ...baseUnknown,
      action: "uncategorized",
      targetId: null,
      customCategoryName: defaultCustomName,
      color: defaultColor,
      icon: defaultIcon,
    };
  }

  if (info.minorCategory) {
    const matchedChild = lookup.childCategoryByNormKey.get(
      `${info.kind}:${normalizeMappingKey(info.majorCategory)}>${normalizeMappingKey(info.minorCategory)}`,
    );
    if (matchedChild) {
      return {
        ...baseUnknown,
        action: "merge",
        targetId: matchedChild.id,
        customCategoryName: defaultCustomName,
        color: matchedChild.color,
        icon: matchedChild.icon,
      };
    }
  } else {
    const matchedTop = lookup.topCategoryByNormKey.get(
      `${info.kind}:${normalizeMappingKey(info.majorCategory)}`,
    );
    if (matchedTop) {
      return {
        ...baseUnknown,
        action: "merge",
        targetId: matchedTop.id,
        customCategoryName: matchedTop.name,
        color: matchedTop.color,
        icon: matchedTop.icon,
      };
    }
  }

  return {
    ...baseUnknown,
    action: "custom_name",
    targetId: null,
    customCategoryName: defaultCustomName,
    color: defaultColor,
    icon: defaultIcon,
  };
}

/**
 * 取り込み予定の `RawEvent` 群から `大項目 > 中項目` 単位のカテゴリマッピングドラフト一覧を構築する
 */
export function buildCategoryMappingDrafts(
  events: readonly RawEvent[],
  existingCategories: readonly Category[],
  savedRules: readonly ImportMappingRule[],
): CategoryMappingDraft[] {
  const counts = collectCategorySourceCounts(events);
  const lookup = buildExistingCategoryLookup(existingCategories, savedRules);
  const drafts: CategoryMappingDraft[] = [];

  for (const [normKey, info] of counts.entries()) {
    drafts.push(resolveSingleCategoryMappingDraft(normKey, info, lookup));
  }

  drafts.sort((a, b) => {
    if (a.isKnownRule !== b.isKnownRule) {
      return a.isKnownRule ? 1 : -1;
    }
    return b.count - a.count || a.sourceKey.localeCompare(b.sourceKey);
  });

  return drafts;
}

/**
 * 確定した口座・カテゴリ解決マップを `RawEvent[]` へ非破壊コピーで適用する
 *
 * - `accountMap` の値が `null` の場合は明示的に「口座なし（`accountId: null`）」を設定する。
 * - `categoryMap` の値が `null` の場合は明示的に未分類（`mappedCategoryId: undefined`・`categoryId: undefined`・`categoryHint: undefined`）とする。
 */
export function applyMappingsToRawEvents(
  events: readonly RawEvent[],
  accountMap: ReadonlyMap<string, string | null>,
  categoryMap: ReadonlyMap<string, string | null>,
  defaultAccountId?: string | null,
): RawEvent[] {
  return events.map((ev) => {
    const nextPayload: Record<string, unknown> = { ...ev.payload };
    let nextAccountId: string | null | undefined = ev.accountId;

    const rawAccountHint =
      typeof ev.payload.accountNameHint === "string"
        ? ev.payload.accountNameHint.trim()
        : "";
    if (rawAccountHint) {
      const normAccKey = normalizeMappingKey(rawAccountHint);
      if (accountMap.has(normAccKey)) {
        nextAccountId = accountMap.get(normAccKey) ?? null;
      }
    } else if (nextAccountId === undefined && defaultAccountId !== undefined) {
      nextAccountId = defaultAccountId;
    }

    const isTransfer =
      ev.payload.isTransfer === true || ev.payload.isTransferHint === true;
    if (!isTransfer) {
      const extracted = extractCsvCategorySourceKeyFromEvent(ev);
      if (extracted) {
        const kind: CategoryKind = ev.amount < 0 ? "expense" : "income";
        const fullKey = `${kind}:${normalizeMappingKey(extracted.sourceKey)}`;
        const majorOnlyKey = `${kind}:${normalizeMappingKey(extracted.majorCategory)}`;
        let matchedKey: string | null = null;
        if (categoryMap.has(fullKey)) {
          matchedKey = fullKey;
        } else if (categoryMap.has(majorOnlyKey)) {
          matchedKey = majorOnlyKey;
        }
        if (matchedKey) {
          const resolvedCatId = categoryMap.get(matchedKey);
          if (resolvedCatId) {
            nextPayload.mappedCategoryId = resolvedCatId;
            nextPayload.categoryId = resolvedCatId;
          } else {
            nextPayload.mappedCategoryId = undefined;
            nextPayload.categoryId = undefined;
            nextPayload.categoryHint = undefined;
          }
        }
      }
    }

    return {
      ...ev,
      accountId: nextAccountId,
      payload: nextPayload,
    };
  });
}
