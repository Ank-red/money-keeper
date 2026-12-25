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

/** `RawEvent` から CSV カテゴリマッピングキー（`大項目 > 中項目`）を抽出する */
export function extractCsvCategorySourceKeyFromEvent(ev: RawEvent): {
  sourceKey: string;
  majorCategory: string;
  minorCategory: string;
} | null {
  const rawMajor =
    typeof ev.payload.majorCategory === "string"
      ? ev.payload.majorCategory.normalize("NFKC").trim()
      : typeof ev.payload.categoryHint === "string"
        ? ev.payload.categoryHint.normalize("NFKC").trim()
        : "";
  if (!rawMajor) {
    return null;
  }
  const rawMinor =
    typeof ev.payload.minorCategory === "string"
      ? ev.payload.minorCategory.normalize("NFKC").trim()
      : typeof ev.payload.rawMinorCategory === "string"
        ? ev.payload.rawMinorCategory.normalize("NFKC").trim()
        : "";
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

/** 金融機関名から初期口座カテゴリ ID・アイコンを推定する */
export function inferAccountCategoryFromInstitutionName(name: string): {
  categoryId: string;
  icon: string;
} {
  const normalized = name.normalize("NFKC").trim();
  const lower = normalized.toLowerCase();

  if (
    lower.includes("財布") ||
    lower.includes("現金") ||
    lower.includes("cash")
  ) {
    return {
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
      icon: "payments",
    };
  }
  if (
    lower.includes("デビット") ||
    lower.includes("debit") ||
    lower === "amazon" ||
    lower === "amazon.co.jp" ||
    lower === "アマゾン"
  ) {
    return {
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.passthrough,
      icon: "swap_horiz",
    };
  }
  if (
    lower.includes("suica") ||
    lower.includes("icoca") ||
    lower.includes("pasmo") ||
    lower.includes("pitapa") ||
    lower.includes("nimoca") ||
    lower.includes("kitaca") ||
    lower.includes("manaca") ||
    lower.includes("sugoca") ||
    lower.includes("toica") ||
    lower.includes("ゆめか") ||
    lower.includes("kyash") ||
    lower.includes("pay") ||
    lower.includes("waon") ||
    lower.includes("nanaco") ||
    lower.includes("edy") ||
    lower.includes("quicpay") ||
    lower.includes("電子マネー") ||
    lower.includes("mobiry") ||
    /(?:^|[\s(（・/])iD(?:$|[\s)）決済・/])/.test(normalized) ||
    /\bid\b/.test(lower)
  ) {
    return {
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.emoney,
      icon: "contactless",
    };
  }
  if (
    lower.includes("カード") ||
    lower.includes("card") ||
    lower.includes("visa") ||
    lower.includes("master") ||
    lower.includes("jcb") ||
    lower.includes("amex") ||
    lower.includes("vpass")
  ) {
    return {
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.credit,
      icon: "credit_card",
    };
  }
  if (
    lower.includes("定期") ||
    lower.includes("積立") ||
    lower.includes("nisa") ||
    lower.includes("ideco") ||
    lower.includes("証券")
  ) {
    return {
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.lockedSavings,
      icon: "savings",
    };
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
  for (const [normKey, info] of counts.entries()) {
    const inferred = inferAccountCategoryFromInstitutionName(info.display);
    const saved = ruleByNormKey.get(normKey);

    if (saved) {
      if (saved.action === "unlinked") {
        drafts.push({
          sourceKey: info.display,
          count: info.count,
          isKnownRule: true,
          action: "unlinked",
          targetId: null,
          accountCategoryId: saved.accountCategoryId ?? inferred.categoryId,
          icon: saved.icon ?? inferred.icon,
        });
        continue;
      }
      if (
        (saved.action === "merge" || saved.action === "create") &&
        saved.targetId &&
        accountById.has(saved.targetId)
      ) {
        drafts.push({
          sourceKey: info.display,
          count: info.count,
          isKnownRule: true,
          action: "merge",
          targetId: saved.targetId,
          accountCategoryId: saved.accountCategoryId ?? inferred.categoryId,
          icon: saved.icon ?? inferred.icon,
        });
        continue;
      }
    }

    // 未知の口座名: 自動推定
    if (isUnlinkedInstitutionDefault(info.display)) {
      drafts.push({
        sourceKey: info.display,
        count: info.count,
        isKnownRule: false,
        action: "unlinked",
        targetId: null,
        accountCategoryId: inferred.categoryId,
        icon: inferred.icon,
      });
      continue;
    }

    const matchedExisting = accountByNormName.get(normKey);
    if (matchedExisting) {
      drafts.push({
        sourceKey: info.display,
        count: info.count,
        isKnownRule: false,
        action: "merge",
        targetId: matchedExisting.id,
        accountCategoryId: matchedExisting.categoryId,
        icon: matchedExisting.icon ?? inferred.icon,
      });
      continue;
    }

    drafts.push({
      sourceKey: info.display,
      count: info.count,
      isKnownRule: false,
      action: "create",
      targetId: null,
      accountCategoryId: inferred.categoryId,
      icon: inferred.icon,
    });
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

/**
 * 取り込み予定の `RawEvent` 群から `大項目 > 中項目` 単位のカテゴリマッピングドラフト一覧を構築する
 */
export function buildCategoryMappingDrafts(
  events: readonly RawEvent[],
  existingCategories: readonly Category[],
  savedRules: readonly ImportMappingRule[],
): CategoryMappingDraft[] {
  const counts = new Map<
    string,
    {
      sourceKey: string;
      majorCategory: string;
      minorCategory: string;
      kind: CategoryKind;
      count: number;
    }
  >();

  for (const ev of events) {
    const isTransfer =
      ev.payload.isTransfer === true || ev.payload.isTransferHint === true;
    if (isTransfer) {
      continue;
    }
    const extracted = extractCsvCategorySourceKeyFromEvent(ev);
    if (!extracted) {
      continue;
    }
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

  const categoryById = new Map<string, Category>();
  const topCategoryByNormKey = new Map<string, Category>();
  const childCategoryByNormKey = new Map<string, Category>();
  for (const cat of existingCategories) {
    categoryById.set(cat.id, cat);
  }
  for (const cat of existingCategories) {
    if (cat.archived) {
      continue;
    }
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

  const drafts: CategoryMappingDraft[] = [];
  for (const [normKey, info] of counts.entries()) {
    const defaultCustomName = info.minorCategory
      ? `${info.majorCategory} / ${info.minorCategory}`
      : info.majorCategory;
    const defaultColor = pickCategoryColor(info.majorCategory);
    const defaultIcon = info.kind === "income" ? "payments" : "category";
    const saved =
      ruleByNormKey.get(normKey) ??
      ruleByNormKey.get(
        `${info.kind}:${normalizeMappingKey(info.majorCategory)}`,
      );

    if (saved) {
      if (saved.action === "uncategorized") {
        drafts.push({
          sourceKey: info.sourceKey,
          majorCategory: info.majorCategory,
          minorCategory: info.minorCategory,
          categoryKind: info.kind,
          count: info.count,
          isKnownRule: true,
          action: "uncategorized",
          targetId: null,
          customCategoryName: defaultCustomName,
          color: saved.color ?? defaultColor,
          icon: saved.icon ?? defaultIcon,
        });
        continue;
      }
      if (
        saved.action === "merge" &&
        saved.targetId &&
        categoryById.has(saved.targetId)
      ) {
        drafts.push({
          sourceKey: info.sourceKey,
          majorCategory: info.majorCategory,
          minorCategory: info.minorCategory,
          categoryKind: info.kind,
          count: info.count,
          isKnownRule: true,
          action: "merge",
          targetId: saved.targetId,
          customCategoryName: saved.customCategoryName ?? defaultCustomName,
          color: saved.color ?? defaultColor,
          icon: saved.icon ?? defaultIcon,
        });
        continue;
      }
      if (saved.action === "custom_name" && saved.customCategoryName) {
        if (saved.targetId && categoryById.has(saved.targetId)) {
          drafts.push({
            sourceKey: info.sourceKey,
            majorCategory: info.majorCategory,
            minorCategory: info.minorCategory,
            categoryKind: info.kind,
            count: info.count,
            isKnownRule: true,
            action: "merge",
            targetId: saved.targetId,
            customCategoryName: saved.customCategoryName,
            color: saved.color ?? defaultColor,
            icon: saved.icon ?? defaultIcon,
          });
          continue;
        }
        drafts.push({
          sourceKey: info.sourceKey,
          majorCategory: info.majorCategory,
          minorCategory: info.minorCategory,
          categoryKind: info.kind,
          count: info.count,
          isKnownRule: true,
          action: "custom_name",
          targetId: null,
          customCategoryName: saved.customCategoryName,
          color: saved.color ?? defaultColor,
          icon: saved.icon ?? defaultIcon,
        });
        continue;
      }
    }

    if (isUncategorizedMajorCategoryDefault(info.majorCategory)) {
      drafts.push({
        sourceKey: info.sourceKey,
        majorCategory: info.majorCategory,
        minorCategory: info.minorCategory,
        categoryKind: info.kind,
        count: info.count,
        isKnownRule: false,
        action: "uncategorized",
        targetId: null,
        customCategoryName: defaultCustomName,
        color: defaultColor,
        icon: defaultIcon,
      });
      continue;
    }

    // 1. `親 > 子` の既存小カテゴリ完全一致
    if (info.minorCategory) {
      const matchedChild = childCategoryByNormKey.get(
        `${info.kind}:${normalizeMappingKey(info.majorCategory)}>${normalizeMappingKey(info.minorCategory)}`,
      );
      if (matchedChild) {
        drafts.push({
          sourceKey: info.sourceKey,
          majorCategory: info.majorCategory,
          minorCategory: info.minorCategory,
          categoryKind: info.kind,
          count: info.count,
          isKnownRule: false,
          action: "merge",
          targetId: matchedChild.id,
          customCategoryName: defaultCustomName,
          color: matchedChild.color,
          icon: matchedChild.icon,
        });
        continue;
      }
    }

    // 2. 中項目なし（または中項目名単独）で既存親カテゴリ完全一致
    if (!info.minorCategory) {
      const matchedTop = topCategoryByNormKey.get(
        `${info.kind}:${normalizeMappingKey(info.majorCategory)}`,
      );
      if (matchedTop) {
        drafts.push({
          sourceKey: info.sourceKey,
          majorCategory: info.majorCategory,
          minorCategory: info.minorCategory,
          categoryKind: info.kind,
          count: info.count,
          isKnownRule: false,
          action: "merge",
          targetId: matchedTop.id,
          customCategoryName: matchedTop.name,
          color: matchedTop.color,
          icon: matchedTop.icon,
        });
        continue;
      }
    }

    // 3. 未知の組み合わせは文字列指定（同名既存や複数行同一指定は確定時に自動合流）
    drafts.push({
      sourceKey: info.sourceKey,
      majorCategory: info.majorCategory,
      minorCategory: info.minorCategory,
      categoryKind: info.kind,
      count: info.count,
      isKnownRule: false,
      action: "custom_name",
      targetId: null,
      customCategoryName: defaultCustomName,
      color: defaultColor,
      icon: defaultIcon,
    });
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
        const matchedKey = categoryMap.has(fullKey)
          ? fullKey
          : categoryMap.has(majorOnlyKey)
            ? majorOnlyKey
            : null;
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
