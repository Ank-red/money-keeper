/** 家計簿台帳のマスターエンティティ入力契約・並び替え・プレーン複製・永続化カタログモジュール */

import type { MoneyKeeperDatabase } from "./db.ts";
import { upsertBudgetRecord } from "./db.ts";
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
  TransactionType,
} from "./types.ts";
import { DEFAULT_ACCOUNT_CATEGORY_IDS } from "./types.ts";

type WithOptionalId<T extends { id: string }> = Omit<T, "id"> & {
  id?: string;
};

/** 手動取引登録・編集の入力パラメータ */
export interface ManualTransactionInput {
  date: string;
  type: TransactionType;
  amount: number;
  accountId: string | null;
  toAccountId?: string | null;
  categoryId?: string;
  payee: string;
  description: string;
}

/** 口座カテゴリ作成・編集の入力パラメータ（`AccountCategory` 由来） */
export type SaveAccountCategoryInput = Omit<
  WithOptionalId<AccountCategory>,
  "sortOrder" | "icon"
> & { icon?: string };

/** 口座作成・編集の入力パラメータ（`Account` 由来） */
export type SaveAccountInput = Omit<
  WithOptionalId<Account>,
  "sortOrder" | "createdAt" | "updatedAt" | "linkBehavior" | "archived"
> & {
  linkBehavior?: AccountLinkBehavior;
  archived?: boolean;
};

/** カテゴリ作成・編集の入力パラメータ（`Category` 由来） */
export type SaveCategoryInput = Omit<
  WithOptionalId<Category>,
  "sortOrder" | "archived"
> & { archived?: boolean };

/** 予算作成・編集の入力パラメータ（`Budget` 由来） */
export type SaveBudgetInput = WithOptionalId<Budget>;

/** カスタムページ作成・編集の入力パラメータ（`CustomPage` 由来） */
export type SaveCustomPageInput = Omit<
  WithOptionalId<CustomPage>,
  "sortOrder" | "createdAt" | "updatedAt"
>;

/** 現在のローカル年月（`YYYY-MM`）を取得する */
export function getCurrentYearMonth(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/** 親カテゴリ→配下小カテゴリの順に整列した有効カテゴリ一覧を構築する */
export function buildOrderedCategoriesByKind(
  sortedCategories: readonly Category[],
  categoriesById: ReadonlyMap<string, Category>,
  kind: Category["kind"],
  options: {
    includeArchived?: boolean;
    formatName: (cat: Category, map: ReadonlyMap<string, Category>) => string;
  },
): Array<{ category: Category; depth: 0 | 1; label: string }> {
  const includeArchived = options.includeArchived ?? false;
  const filtered = sortedCategories.filter(
    (c) => c.kind === kind && (includeArchived || !c.archived),
  );
  const parents = filtered.filter((c) => !c.parentId);
  const childrenByParent = new Map<string, Category[]>();
  const orphans: Category[] = [];
  for (const c of filtered) {
    if (!c.parentId) continue;
    const parent = filtered.find((p) => p.id === c.parentId);
    if (parent) {
      const list = childrenByParent.get(parent.id) ?? [];
      list.push(c);
      childrenByParent.set(parent.id, list);
    } else {
      orphans.push(c);
    }
  }
  const result: Array<{ category: Category; depth: 0 | 1; label: string }> = [];
  for (const parent of parents) {
    result.push({ category: parent, depth: 0, label: parent.name });
    for (const child of childrenByParent.get(parent.id) ?? []) {
      result.push({
        category: child,
        depth: 1,
        label: `${parent.name} / ${child.name}`,
      });
    }
  }
  for (const orphan of orphans) {
    result.push({
      category: orphan,
      depth: 0,
      label: options.formatName(orphan, categoriesById),
    });
  }
  return result;
}

/** 取引を日付降順・作成日時降順でソートする比較関数 */
export function compareTransactionsDesc(
  a: Transaction,
  b: Transaction,
): number {
  const dateDiff = b.date.localeCompare(a.date);
  if (dateDiff !== 0) {
    return dateDiff;
  }
  return b.createdAt.localeCompare(a.createdAt);
}

function unwrapPlainValue(
  value: unknown,
  seen: WeakMap<object, unknown> = new WeakMap(),
): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (value instanceof Uint8Array) {
    return new Uint8Array(value);
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) {
      out.push(unwrapPlainValue(value[i], seen));
    }
    return out;
  }
  const plain: Record<string, unknown> = {};
  seen.set(value, plain);
  for (const key of Object.keys(value)) {
    plain[key] = unwrapPlainValue(
      (value as Record<string, unknown>)[key],
      seen,
    );
  }
  return plain;
}

/** 任意の JS `Proxy` を含む値を `DataCloneError` なしで安全にプレーン値へディープクローンする */
export function clonePlainValue<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return structuredClone(unwrapPlainValue(value)) as T;
  }
}

/** 口座一覧の並び替え純粋計算（`visibleOnly: true` 時は非アーカイブ口座同士で直接入れ替える） */
export function reorderAccountList(
  accounts: readonly Account[],
  accountId: string,
  direction: "up" | "down",
  options: { visibleOnly?: boolean; now?: string } = {},
): Account[] | null {
  const visibleOnly = options.visibleOnly ?? false;
  const now = options.now ?? new Date().toISOString();
  const sorted = [...accounts].sort((a, b) => a.sortOrder - b.sortOrder);
  const idx = sorted.findIndex((a) => a.id === accountId);
  if (idx < 0) {
    return null;
  }

  let targetIdx = -1;
  if (!visibleOnly) {
    targetIdx = direction === "up" ? idx - 1 : idx + 1;
  } else {
    const step = direction === "up" ? -1 : 1;
    for (
      let cursor = idx + step;
      cursor >= 0 && cursor < sorted.length;
      cursor += step
    ) {
      if (!sorted[cursor]!.archived) {
        targetIdx = cursor;
        break;
      }
    }
  }

  if (targetIdx < 0 || targetIdx >= sorted.length) {
    return null;
  }

  const next = [...sorted];
  const temp = next[idx]!;
  next[idx] = next[targetIdx]!;
  next[targetIdx] = temp;

  return next.map((acc, index) => ({
    ...clonePlainValue(acc),
    sortOrder: index,
    updatedAt: now,
  }));
}

/** 口座カテゴリを作成または更新して永続化する */
export async function persistAccountCategory(
  database: MoneyKeeperDatabase,
  currentCategories: readonly AccountCategory[],
  input: SaveAccountCategoryInput,
): Promise<{ record: AccountCategory; accountCategories: AccountCategory[] }> {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error("口座カテゴリ名を入力してください。");
  }
  const existing = input.id
    ? currentCategories.find((c) => c.id === input.id)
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
        includeInSpendable: input.showBalance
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
          currentCategories.reduce((max, c) => Math.max(max, c.sortOrder), -1) +
          1,
      };

  await database.accountCategories.put(clonePlainValue(record));
  const accountCategories = existing
    ? currentCategories.map((c) => (c.id === record.id ? record : c))
    : [...currentCategories, record];
  return { record, accountCategories };
}

/** 口座カテゴリを使用状況検証付きで削除する */
export async function removeAccountCategoryRecord(
  database: MoneyKeeperDatabase,
  state: {
    readonly accountCategories: readonly AccountCategory[];
    readonly accounts: readonly Account[];
  },
  categoryId: string,
): Promise<{
  deleted: boolean;
  reason?: string;
  accountCategories: AccountCategory[];
}> {
  const inUse = state.accounts.some((acc) => acc.categoryId === categoryId);
  if (inUse) {
    return {
      deleted: false,
      reason:
        "この口座カテゴリを使用中の口座が存在するため削除できません。先に口座のカテゴリを変更してください。",
      accountCategories: [...state.accountCategories],
    };
  }
  if (state.accountCategories.length <= 1) {
    return {
      deleted: false,
      reason: "最低 1 つの口座カテゴリが必要です。",
      accountCategories: [...state.accountCategories],
    };
  }
  await database.accountCategories.delete(categoryId);
  return {
    deleted: true,
    accountCategories: state.accountCategories.filter(
      (c) => c.id !== categoryId,
    ),
  };
}

function resolveAccountLinkFields(
  input: SaveAccountInput,
  existing: Account | undefined,
  nextId: string,
): { linkedAccountId: string | null; linkBehavior: AccountLinkBehavior } {
  const rawLinkedId =
    input.linkedAccountId === undefined
      ? (existing?.linkedAccountId ?? null)
      : input.linkedAccountId || null;
  const normalizedLinkedId = rawLinkedId === nextId ? null : rawLinkedId;
  const linkBehavior: AccountLinkBehavior =
    input.linkBehavior ?? existing?.linkBehavior ?? "none";
  return {
    linkedAccountId: linkBehavior === "none" ? null : normalizedLinkedId,
    linkBehavior,
  };
}

function buildAccountRecordForPersist(params: {
  input: SaveAccountInput;
  trimmedName: string;
  existing: Account | undefined;
  resolvedCategoryId: string;
  currentAccounts: readonly Account[];
  now: string;
}): Account {
  const {
    input,
    trimmedName,
    existing,
    resolvedCategoryId,
    currentAccounts,
    now,
  } = params;
  const nextId = existing?.id ?? crypto.randomUUID();
  const { linkedAccountId, linkBehavior: nextBehavior } =
    resolveAccountLinkFields(input, existing, nextId);
  const initialBalance = Math.round(input.initialBalance);
  const color = input.color?.trim() || undefined;

  if (existing) {
    return {
      ...clonePlainValue(existing),
      name: trimmedName,
      categoryId: resolvedCategoryId,
      initialBalance,
      linkedAccountId,
      linkBehavior: nextBehavior,
      color,
      icon: input.icon?.trim() || existing.icon,
      archived: input.archived ?? existing.archived,
      updatedAt: now,
    };
  }

  const nextSortOrder =
    currentAccounts.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1;
  return {
    id: nextId,
    name: trimmedName,
    categoryId: resolvedCategoryId,
    initialBalance,
    linkedAccountId,
    linkBehavior: nextBehavior,
    color,
    icon: input.icon?.trim() || "account_balance_wallet",
    sortOrder: nextSortOrder,
    archived: input.archived ?? false,
    createdAt: now,
    updatedAt: now,
  };
}

/** 口座を作成または更新して永続化する */
export async function persistAccountRecord(
  database: MoneyKeeperDatabase,
  state: {
    readonly accounts: readonly Account[];
    readonly accountCategoriesById: ReadonlyMap<string, AccountCategory>;
    readonly sortedAccountCategories: readonly AccountCategory[];
  },
  input: SaveAccountInput,
): Promise<{ record: Account; accounts: Account[] }> {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error("口座名を入力してください。");
  }
  if (!Number.isFinite(input.initialBalance)) {
    throw new Error("初期残高には有効な数値を入力してください。");
  }

  const now = new Date().toISOString();
  const existing = input.id
    ? state.accounts.find((a) => a.id === input.id)
    : undefined;

  const resolvedCategoryId = state.accountCategoriesById.has(input.categoryId)
    ? input.categoryId
    : (state.sortedAccountCategories[0]?.id ??
      DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash);

  const record = buildAccountRecordForPersist({
    input,
    trimmedName,
    existing,
    resolvedCategoryId,
    currentAccounts: state.accounts,
    now,
  });

  await database.accounts.put(clonePlainValue(record));
  const accounts = existing
    ? state.accounts.map((a) => (a.id === record.id ? record : a))
    : [...state.accounts, record];
  return { record, accounts };
}

/** 口座の並び順変更を永続化して新しい口座配列を返す */
export async function persistMovedAccounts(
  database: MoneyKeeperDatabase,
  sortedAccounts: readonly Account[],
  accountId: string,
  options: { direction: "up" | "down"; visibleOnly?: boolean },
): Promise<Account[] | null> {
  const updated = reorderAccountList(
    sortedAccounts,
    accountId,
    options.direction,
    { visibleOnly: options.visibleOnly ?? false },
  );
  if (!updated) {
    return null;
  }
  await database.accounts.bulkPut(clonePlainValue(updated));
  return updated;
}

/** 口座のアーカイブ状態を反転して永続化する */
export async function persistToggledAccountArchive(
  database: MoneyKeeperDatabase,
  currentAccounts: readonly Account[],
  accountId: string,
): Promise<Account[] | null> {
  const existing = currentAccounts.find((a) => a.id === accountId);
  if (!existing) {
    return null;
  }
  const updated: Account = {
    ...clonePlainValue(existing),
    archived: !existing.archived,
    updatedAt: new Date().toISOString(),
  };
  await database.accounts.put(clonePlainValue(updated));
  return currentAccounts.map((a) => (a.id === accountId ? updated : a));
}

/** 取引参照がない口座のみ削除して永続化する */
export async function removeAccountRecord(
  database: MoneyKeeperDatabase,
  state: {
    readonly accounts: readonly Account[];
    readonly transactions: readonly Transaction[];
  },
  accountId: string,
): Promise<{ deleted: boolean; reason?: string; accounts: Account[] }> {
  const usedInTransactions = state.transactions.some(
    (tx) => tx.accountId === accountId || tx.toAccountId === accountId,
  );
  if (usedInTransactions) {
    return {
      deleted: false,
      reason:
        "この口座を参照する取引が存在するため削除できません。代わりにアーカイブしてください。",
      accounts: [...state.accounts],
    };
  }
  if (state.accounts.length <= 1) {
    return {
      deleted: false,
      reason: "最低 1 つの口座が必要です。",
      accounts: [...state.accounts],
    };
  }
  await database.accounts.delete(accountId);
  return {
    deleted: true,
    accounts: state.accounts.filter((a) => a.id !== accountId),
  };
}

/** 取引カテゴリを作成または更新して永続化する */
export async function persistCategoryRecord(
  database: MoneyKeeperDatabase,
  currentCategories: readonly Category[],
  input: SaveCategoryInput,
): Promise<{ record: Category; categories: Category[] }> {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error("カテゴリ名を入力してください。");
  }
  const existing = input.id
    ? currentCategories.find((c) => c.id === input.id)
    : undefined;

  const rawParentId =
    input.parentId === undefined
      ? (existing?.parentId ?? null)
      : input.parentId || null;
  const validParent =
    rawParentId && rawParentId !== existing?.id
      ? currentCategories.find(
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
          currentCategories.reduce((max, c) => Math.max(max, c.sortOrder), 0) +
          1,
        archived: input.archived ?? false,
      };

  await database.categories.put(clonePlainValue(record));
  const categories = existing
    ? currentCategories.map((c) => (c.id === record.id ? record : c))
    : [...currentCategories, record];
  return { record, categories };
}

/** 文字列指定（単一名または `親 / 子`）からカテゴリを確保して永続化する */
export async function ensureCategoryRecordByNameSpec(
  database: MoneyKeeperDatabase,
  currentCategories: readonly Category[],
  spec: string,
  options: {
    kind: CategoryKind;
    parentId?: string | null;
    color?: string;
    icon?: string;
  },
): Promise<{ category: Category; categories: Category[] }> {
  const parsed = parseCategoryNameSpec(spec);
  if (!parsed) {
    throw new Error("カテゴリ名を入力してください。");
  }

  let workingCategories = [...currentCategories];
  let parentId: string | null = options.parentId ?? null;
  if (parsed.parentName) {
    const normParent = normalizeMappingKey(parsed.parentName);
    const existingParent = workingCategories.find(
      (c) =>
        !c.archived &&
        c.kind === options.kind &&
        !c.parentId &&
        normalizeMappingKey(c.name) === normParent,
    );
    if (existingParent) {
      parentId = existingParent.id;
    } else {
      const createdParent = await persistCategoryRecord(
        database,
        workingCategories,
        {
          name: parsed.parentName,
          kind: options.kind,
          parentId: null,
          color: options.color ?? pickCategoryColor(parsed.parentName),
          icon:
            options.icon ??
            (options.kind === "income" ? "payments" : "category"),
        },
      );
      workingCategories = createdParent.categories;
      parentId = createdParent.record.id;
    }
  }

  const normName = normalizeMappingKey(parsed.name);
  const existingTarget = workingCategories.find(
    (c) =>
      !c.archived &&
      c.kind === options.kind &&
      (c.parentId ?? null) === parentId &&
      normalizeMappingKey(c.name) === normName,
  );
  if (existingTarget) {
    return { category: existingTarget, categories: workingCategories };
  }

  const created = await persistCategoryRecord(database, workingCategories, {
    name: parsed.name,
    kind: options.kind,
    parentId,
    color: options.color ?? pickCategoryColor(parsed.name),
    icon: options.icon ?? (options.kind === "income" ? "payments" : "category"),
  });
  return { category: created.record, categories: created.categories };
}

/** 同一収支区分内でカテゴリの並び順を上下へ移動して永続化する */
export async function persistMovedCategories(
  database: MoneyKeeperDatabase,
  state: {
    readonly categories: readonly Category[];
    readonly sortedCategories: readonly Category[];
  },
  categoryId: string,
  direction: "up" | "down",
): Promise<Category[] | null> {
  const target = state.categories.find((c) => c.id === categoryId);
  if (!target) {
    return null;
  }
  const sameKind = state.sortedCategories.filter((c) => c.kind === target.kind);
  const idx = sameKind.findIndex((c) => c.id === categoryId);
  const swapIdx = direction === "up" ? idx - 1 : idx + 1;
  if (idx < 0 || swapIdx < 0 || swapIdx >= sameKind.length) {
    return null;
  }

  const nextSameKind = [...sameKind];
  const tmp = nextSameKind[idx]!;
  nextSameKind[idx] = nextSameKind[swapIdx]!;
  nextSameKind[swapIdx] = tmp;

  const baseOffset = target.kind === "income" ? 100 : 0;
  const updatedSameKind = nextSameKind.map((cat, index) => ({
    ...clonePlainValue(cat),
    sortOrder: baseOffset + index,
  }));

  await database.categories.bulkPut(clonePlainValue(updatedSameKind));
  const updatedMap = new Map(updatedSameKind.map((c) => [c.id, c]));
  return state.categories.map((c) => updatedMap.get(c.id) ?? c);
}

/** カテゴリのアーカイブ状態を反転して永続化する */
export async function persistToggledCategoryArchive(
  database: MoneyKeeperDatabase,
  currentCategories: readonly Category[],
  categoryId: string,
): Promise<Category[] | null> {
  const existing = currentCategories.find((c) => c.id === categoryId);
  if (!existing) {
    return null;
  }
  const updated: Category = {
    ...clonePlainValue(existing),
    archived: !existing.archived,
  };
  await database.categories.put(clonePlainValue(updated));
  return currentCategories.map((c) => (c.id === categoryId ? updated : c));
}

/** 予算を作成または同一 `(yearMonth, categoryId)` の既存予算を upsert 更新して永続化する */
export async function persistBudgetRecord(
  database: MoneyKeeperDatabase,
  currentBudgets: readonly Budget[],
  input: SaveBudgetInput,
): Promise<{ saved: Budget; budgets: Budget[] }> {
  const { saved, removedDuplicateIds } = await upsertBudgetRecord(
    database,
    input,
  );
  const removedSet = new Set(removedDuplicateIds);
  const remaining = currentBudgets.filter((b) => !removedSet.has(b.id));
  const exists = remaining.some((b) => b.id === saved.id);
  const budgets = exists
    ? remaining.map((b) => (b.id === saved.id ? saved : b))
    : [...remaining, saved];
  return { saved, budgets };
}

/** カスタムページを作成または更新して永続化する */
export async function persistCustomPageRecord(
  database: MoneyKeeperDatabase,
  currentPages: readonly CustomPage[],
  input: SaveCustomPageInput,
): Promise<{ record: CustomPage; customPages: CustomPage[] }> {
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

  const duplicateSlug = currentPages.find(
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
    ? currentPages.find((p) => p.id === input.id)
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
          currentPages.reduce((max, p) => Math.max(max, p.sortOrder), -1) + 1,
        createdAt: now,
        updatedAt: now,
      };

  await database.customPages.put(clonePlainValue(record));
  const customPages = existing
    ? currentPages.map((p) => (p.id === record.id ? record : p))
    : [...currentPages, record];
  return { record, customPages };
}
