/**
 * 家計簿台帳の口座カテゴリ・口座・取引カテゴリ・予算・カスタムページ CRUD 操作モジュール
 */

import { type MoneyKeeperDatabase, upsertBudgetRecord } from "./db.ts";
import {
  normalizeMappingKey,
  parseCategoryNameSpec,
  pickCategoryColor,
} from "./importMapping.ts";
import type {
  Account,
  AccountCategory,
  AccountLinkBehavior,
  Budget,
  Category,
  CategoryKind,
  CustomPage,
  MarkdownWidget,
  Transaction,
} from "./types.ts";
import { DEFAULT_ACCOUNT_CATEGORY_IDS } from "./types.ts";
import {
  clonePlainValue,
  reorderAccountList,
  type SaveAccountCategoryInput,
  type SaveAccountInput,
  type SaveBudgetInput,
  type SaveCategoryInput,
  type SaveCustomPageInput,
} from "./ledgerHelpers.ts";

/** エンティティ CRUD 操作に必要な状態アクセス契約 */
export interface LedgerEntityOpsContext {
  database: MoneyKeeperDatabase;
  settings: {
    syncMenuWithCustomPages(
      pages: CustomPage[],
      persist?: boolean,
    ): Promise<void>;
  };
  accounts: Account[];
  readonly sortedAccounts: Account[];
  accountCategories: AccountCategory[];
  readonly accountCategoriesById: Map<string, AccountCategory>;
  readonly sortedAccountCategories: AccountCategory[];
  categories: Category[];
  readonly sortedCategories: Category[];
  transactions: Transaction[];
  budgets: Budget[];
  customPages: CustomPage[];
  readonly sortedCustomPages: CustomPage[];
  refresh(): Promise<void>;
}

/** 口座カテゴリを作成または更新する */
export async function saveAccountCategoryOp(
  ctx: LedgerEntityOpsContext,
  input: SaveAccountCategoryInput,
): Promise<AccountCategory> {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error("口座カテゴリ名を入力してください。");
  }
  const existing = input.id
    ? ctx.accountCategories.find((c) => c.id === input.id)
    : undefined;

  const record: AccountCategory = existing
    ? {
        ...clonePlainValue(existing),
        name: trimmedName,
        icon: input.icon?.trim() || existing.icon,
        showBalance: input.showBalance,
        includeInTotalAssets: input.showBalance
          ? input.includeInTotalAssets
          : false,
        includeInSpendable:
          input.showBalance && input.includeInTotalAssets
            ? input.includeInSpendable
            : input.showBalance
              ? input.includeInSpendable
              : false,
      }
    : {
        id: crypto.randomUUID(),
        name: trimmedName,
        icon: input.icon?.trim() || "account_balance_wallet",
        showBalance: input.showBalance,
        includeInTotalAssets: input.showBalance
          ? input.includeInTotalAssets
          : false,
        includeInSpendable: input.showBalance
          ? input.includeInSpendable
          : false,
        sortOrder:
          ctx.accountCategories.reduce(
            (max, c) => Math.max(max, c.sortOrder),
            -1,
          ) + 1,
      };

  await ctx.database.accountCategories.put(clonePlainValue(record));
  if (existing) {
    ctx.accountCategories = ctx.accountCategories.map((c) =>
      c.id === record.id ? record : c,
    );
  } else {
    ctx.accountCategories = [...ctx.accountCategories, record];
  }
  return record;
}

/** 口座カテゴリを削除する（口座で使用中の場合は保護エラーを返す） */
export async function deleteAccountCategoryOp(
  ctx: LedgerEntityOpsContext,
  categoryId: string,
): Promise<{ deleted: boolean; reason?: string }> {
  const inUse = ctx.accounts.some((acc) => acc.categoryId === categoryId);
  if (inUse) {
    return {
      deleted: false,
      reason:
        "この口座カテゴリを使用中の口座が存在するため削除できません。先に口座のカテゴリを変更してください。",
    };
  }
  if (ctx.accountCategories.length <= 1) {
    return {
      deleted: false,
      reason: "最低 1 つの口座カテゴリが必要です。",
    };
  }
  await ctx.database.accountCategories.delete(categoryId);
  ctx.accountCategories = ctx.accountCategories.filter(
    (c) => c.id !== categoryId,
  );
  return { deleted: true };
}

// ===========================================================================
// 口座管理 CRUD
// ===========================================================================

/** 口座を作成または更新する */
export async function saveAccountOp(
  ctx: LedgerEntityOpsContext,
  input: SaveAccountInput,
): Promise<Account> {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error("口座名を入力してください。");
  }
  if (!Number.isFinite(input.initialBalance)) {
    throw new Error("初期残高には有効な数値を入力してください。");
  }

  const now = new Date().toISOString();
  const existing = input.id
    ? ctx.accounts.find((a) => a.id === input.id)
    : undefined;

  const resolvedCategoryId = ctx.accountCategoriesById.has(input.categoryId)
    ? input.categoryId
    : (ctx.sortedAccountCategories[0]?.id ??
      DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash);

  const nextId = existing?.id ?? crypto.randomUUID();
  const rawLinkedId =
    input.linkedAccountId === undefined
      ? (existing?.linkedAccountId ?? null)
      : input.linkedAccountId || null;
  const normalizedLinkedId = rawLinkedId === nextId ? null : rawLinkedId;
  const nextBehavior: AccountLinkBehavior =
    input.linkBehavior ?? existing?.linkBehavior ?? "none";

  const record: Account = existing
    ? {
        ...clonePlainValue(existing),
        name: trimmedName,
        categoryId: resolvedCategoryId,
        initialBalance: Math.round(input.initialBalance),
        linkedAccountId: nextBehavior === "none" ? null : normalizedLinkedId,
        linkBehavior: nextBehavior,
        color: input.color?.trim() || undefined,
        icon: input.icon?.trim() || existing.icon,
        archived: input.archived ?? existing.archived,
        updatedAt: now,
      }
    : {
        id: nextId,
        name: trimmedName,
        categoryId: resolvedCategoryId,
        initialBalance: Math.round(input.initialBalance),
        linkedAccountId: nextBehavior === "none" ? null : normalizedLinkedId,
        linkBehavior: nextBehavior,
        color: input.color?.trim() || undefined,
        icon: input.icon?.trim() || "account_balance_wallet",
        sortOrder:
          ctx.accounts.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1,
        archived: input.archived ?? false,
        createdAt: now,
        updatedAt: now,
      };

  await ctx.database.accounts.put(clonePlainValue(record));
  if (existing) {
    ctx.accounts = ctx.accounts.map((a) => (a.id === record.id ? record : a));
  } else {
    ctx.accounts = [...ctx.accounts, record];
  }
  return record;
}

/** 口座の並び順を上下へ移動する（`visibleOnly` 指定時は非アーカイブ口座同士で直接入れ替える） */
export async function moveAccountOp(
  ctx: LedgerEntityOpsContext,
  accountId: string,
  direction: "up" | "down",
  options: { visibleOnly?: boolean } = {},
): Promise<void> {
  const updated = reorderAccountList(
    ctx.sortedAccounts,
    accountId,
    direction,
    options.visibleOnly ?? false,
  );
  if (!updated) {
    return;
  }

  await ctx.database.accounts.bulkPut(clonePlainValue(updated));
  ctx.accounts = updated;
}

/** 口座のアーカイブ状態を切り替える */
export async function toggleAccountArchivedOp(
  ctx: LedgerEntityOpsContext,
  accountId: string,
): Promise<void> {
  const existing = ctx.accounts.find((a) => a.id === accountId);
  if (!existing) {
    return;
  }
  const updated: Account = {
    ...clonePlainValue(existing),
    archived: !existing.archived,
    updatedAt: new Date().toISOString(),
  };
  await ctx.database.accounts.put(clonePlainValue(updated));
  ctx.accounts = ctx.accounts.map((a) => (a.id === accountId ? updated : a));
}

/** 取引が紐付いていない口座のみ削除する（使用中の場合は保護エラーを返す） */
export async function deleteAccountOp(
  ctx: LedgerEntityOpsContext,
  accountId: string,
): Promise<{ deleted: boolean; reason?: string }> {
  const usedInTransactions = ctx.transactions.some(
    (tx) => tx.accountId === accountId || tx.toAccountId === accountId,
  );
  if (usedInTransactions) {
    return {
      deleted: false,
      reason:
        "この口座を参照する取引が存在するため削除できません。代わりにアーカイブしてください。",
    };
  }
  if (ctx.accounts.length <= 1) {
    return {
      deleted: false,
      reason: "最低 1 つの口座が必要です。",
    };
  }
  await ctx.database.accounts.delete(accountId);
  ctx.accounts = ctx.accounts.filter((a) => a.id !== accountId);
  return { deleted: true };
}

// ===========================================================================
// カテゴリ管理 CRUD
// ===========================================================================

/** カテゴリを作成または更新する */
export async function saveCategoryOp(
  ctx: LedgerEntityOpsContext,
  input: SaveCategoryInput,
): Promise<Category> {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error("カテゴリ名を入力してください。");
  }
  const existing = input.id
    ? ctx.categories.find((c) => c.id === input.id)
    : undefined;

  const rawParentId =
    input.parentId === undefined
      ? (existing?.parentId ?? null)
      : input.parentId || null;
  // 自己参照・存在しない親・異なる収支区分・2階層超えを防止
  const validParent =
    rawParentId && rawParentId !== existing?.id
      ? ctx.categories.find(
          (c) => c.id === rawParentId && c.kind === input.kind && !c.parentId,
        )
      : undefined;
  const resolvedParentId = validParent ? validParent.id : null;

  const record: Category = existing
    ? {
        ...clonePlainValue(existing),
        name: trimmedName,
        kind: input.kind,
        parentId: resolvedParentId,
        color: input.color,
        icon: input.icon.trim() || existing.icon,
        archived: input.archived ?? existing.archived,
      }
    : {
        id: crypto.randomUUID(),
        name: trimmedName,
        kind: input.kind,
        parentId: resolvedParentId,
        color: input.color || pickCategoryColor(trimmedName),
        icon:
          input.icon.trim() ||
          (input.kind === "income" ? "payments" : "category"),
        sortOrder:
          ctx.categories.reduce((max, c) => Math.max(max, c.sortOrder), 0) + 1,
        archived: input.archived ?? false,
      };

  await ctx.database.categories.put(clonePlainValue(record));
  if (existing) {
    ctx.categories = ctx.categories.map((c) =>
      c.id === record.id ? record : c,
    );
  } else {
    ctx.categories = [...ctx.categories, record];
  }
  return record;
}

/**
 * 文字列指定（単一名または `親 / 子`）からカテゴリを確保する（同名既存があれば自動合流）
 */
export async function ensureCategoryByNameSpecOp(
  ctx: LedgerEntityOpsContext,
  spec: string,
  kind: CategoryKind,
  options: { parentId?: string | null; color?: string; icon?: string } = {},
): Promise<Category> {
  const parsed = parseCategoryNameSpec(spec);
  if (!parsed) {
    throw new Error("カテゴリ名を入力してください。");
  }

  let parentId: string | null = options.parentId ?? null;
  if (parsed.parentName) {
    const normParent = normalizeMappingKey(parsed.parentName);
    const existingParent = ctx.categories.find(
      (c) =>
        !c.archived &&
        c.kind === kind &&
        !c.parentId &&
        normalizeMappingKey(c.name) === normParent,
    );
    if (existingParent) {
      parentId = existingParent.id;
    } else {
      const createdParent = await saveCategoryOp(ctx, {
        name: parsed.parentName,
        kind,
        parentId: null,
        color: options.color ?? pickCategoryColor(parsed.parentName),
        icon: options.icon ?? (kind === "income" ? "payments" : "category"),
      });
      parentId = createdParent.id;
    }
  }

  const normName = normalizeMappingKey(parsed.name);
  const existingTarget = ctx.categories.find(
    (c) =>
      !c.archived &&
      c.kind === kind &&
      (c.parentId ?? null) === parentId &&
      normalizeMappingKey(c.name) === normName,
  );
  if (existingTarget) {
    return existingTarget;
  }

  return saveCategoryOp(ctx, {
    name: parsed.name,
    kind,
    parentId,
    color: options.color ?? pickCategoryColor(parsed.name),
    icon: options.icon ?? (kind === "income" ? "payments" : "category"),
  });
}

/** カテゴリの並び順を同一区分（支出/収入）内で上下へ移動する */
export async function moveCategoryOp(
  ctx: LedgerEntityOpsContext,
  categoryId: string,
  direction: "up" | "down",
): Promise<void> {
  const target = ctx.categories.find((c) => c.id === categoryId);
  if (!target) {
    return;
  }
  const sameKind = ctx.sortedCategories.filter((c) => c.kind === target.kind);
  const idx = sameKind.findIndex((c) => c.id === categoryId);
  const swapIdx = direction === "up" ? idx - 1 : idx + 1;
  if (idx < 0 || swapIdx < 0 || swapIdx >= sameKind.length) {
    return;
  }

  const nextSameKind = [...sameKind];
  const tmp = nextSameKind[idx];
  nextSameKind[idx] = nextSameKind[swapIdx];
  nextSameKind[swapIdx] = tmp;

  const baseOffset = target.kind === "income" ? 100 : 0;
  const updatedSameKind = nextSameKind.map((cat, index) => ({
    ...clonePlainValue(cat),
    sortOrder: baseOffset + index,
  }));

  await ctx.database.categories.bulkPut(clonePlainValue(updatedSameKind));
  const updatedMap = new Map(updatedSameKind.map((c) => [c.id, c]));
  ctx.categories = ctx.categories.map((c) => updatedMap.get(c.id) ?? c);
}

/** カテゴリのアーカイブ状態を切り替える */
export async function toggleCategoryArchivedOp(
  ctx: LedgerEntityOpsContext,
  categoryId: string,
): Promise<void> {
  const existing = ctx.categories.find((c) => c.id === categoryId);
  if (!existing) {
    return;
  }
  const updated: Category = {
    ...clonePlainValue(existing),
    archived: !existing.archived,
  };
  await ctx.database.categories.put(clonePlainValue(updated));
  ctx.categories = ctx.categories.map((c) =>
    c.id === categoryId ? updated : c,
  );
}

// ===========================================================================
// 予算管理 CRUD
// ===========================================================================

/** 予算を作成または同一 `(yearMonth, categoryId)` の既存予算を upsert 更新する */
export async function saveBudgetOp(
  ctx: LedgerEntityOpsContext,
  input: SaveBudgetInput,
): Promise<Budget> {
  const { saved, removedDuplicateIds } = await upsertBudgetRecord(
    ctx.database,
    input,
  );
  const removedSet = new Set(removedDuplicateIds);
  const remaining = ctx.budgets.filter((b) => !removedSet.has(b.id));
  const exists = remaining.some((b) => b.id === saved.id);
  ctx.budgets = exists
    ? remaining.map((b) => (b.id === saved.id ? saved : b))
    : [...remaining, saved];
  return saved;
}

/** 予算を削除する */
export async function deleteBudgetOp(
  ctx: LedgerEntityOpsContext,
  budgetId: string,
): Promise<void> {
  await ctx.database.budgets.delete(budgetId);
  ctx.budgets = ctx.budgets.filter((b) => b.id !== budgetId);
}

// ===========================================================================
// カスタムページ管理 CRUD
// ===========================================================================

/** カスタムページを作成または更新する */
export async function saveCustomPageOp(
  ctx: LedgerEntityOpsContext,
  input: SaveCustomPageInput,
): Promise<CustomPage> {
  const title = input.title.trim();
  if (!title) {
    throw new Error("ページタイトルを入力してください。");
  }
  const cleanSlug =
    input.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "") || `page-${Date.now()}`;

  const duplicateSlug = ctx.customPages.find(
    (p) => p.slug === cleanSlug && p.id !== input.id,
  );
  if (duplicateSlug) {
    throw new Error(`スラッグ '${cleanSlug}' は既に使用されています。`);
  }

  const normalizedWidgets: MarkdownWidget[] = clonePlainValue(
    input.widgets,
  ).map((widget, index) => ({
    id: widget.id?.trim() || crypto.randomUUID(),
    title: widget.title.trim(),
    span:
      widget.span === "third" ||
      widget.span === "half" ||
      widget.span === "full"
        ? widget.span
        : "full",
    markdown: widget.markdown,
    sortOrder: index,
    enabled: widget.enabled !== false,
  }));

  const now = new Date().toISOString();
  const existing = input.id
    ? ctx.customPages.find((p) => p.id === input.id)
    : undefined;

  const record: CustomPage = existing
    ? {
        ...clonePlainValue(existing),
        slug: cleanSlug,
        title,
        icon: input.icon.trim() || "article",
        widgets: normalizedWidgets,
        updatedAt: now,
      }
    : {
        id: crypto.randomUUID(),
        slug: cleanSlug,
        title,
        icon: input.icon.trim() || "article",
        widgets: normalizedWidgets,
        sortOrder:
          ctx.customPages.reduce((max, p) => Math.max(max, p.sortOrder), -1) +
          1,
        createdAt: now,
        updatedAt: now,
      };

  await ctx.database.customPages.put(clonePlainValue(record));
  if (existing) {
    ctx.customPages = ctx.customPages.map((p) =>
      p.id === record.id ? record : p,
    );
  } else {
    ctx.customPages = [...ctx.customPages, record];
  }
  await ctx.settings.syncMenuWithCustomPages(ctx.sortedCustomPages, true);
  return record;
}

/** カスタムページを削除する */
export async function deleteCustomPageOp(
  ctx: LedgerEntityOpsContext,
  pageId: string,
): Promise<void> {
  await ctx.database.customPages.delete(pageId);
  ctx.customPages = ctx.customPages.filter((p) => p.id !== pageId);
  await ctx.settings.syncMenuWithCustomPages(ctx.sortedCustomPages, true);
}

// ===========================================================================
// JSON バックアップ・復元
// ===========================================================================
