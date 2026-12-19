/**
 * 家計簿台帳の状態管理における共通入力型・プレーン複製・並び替えヘルパー
 */

import type { MoneyKeeperDatabase } from "../core/db.ts";
import type {
  Account,
  AccountCategory,
  AccountLinkBehavior,
  Budget,
  Category,
  CustomPage,
  Transaction,
  TransactionType,
} from "../core/types.ts";
import type { SettingsState } from "./settingsState.svelte.ts";

/** 既存エンティティ型から `id` のみ任意化した入力ユーティリティ型 */
export type WithOptionalId<T extends { id: string }> = Omit<T, "id"> & {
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
  includeArchived: boolean,
  formatName: (cat: Category, map: ReadonlyMap<string, Category>) => string,
): Array<{ category: Category; depth: 0 | 1; label: string }> {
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
      label: formatName(orphan, categoriesById),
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

/**
 * Svelte `$state` Proxy や生の `Proxy` を再帰的に剥がしプレーン値へ変換する
 */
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

/**
 * Svelte 5 `$state` Proxy や任意の JS `Proxy` を渡しても `DataCloneError` を起こさず
 * 安全にプレーン値へディープクローンするヘルパー
 */
export function safeDeepClone<T>(value: T): T {
  const snapped = $state.snapshot(value);
  try {
    return structuredClone(snapped) as T;
  } catch {
    return structuredClone(unwrapPlainValue(snapped)) as T;
  }
}

/**
 * 口座一覧の並び替え純粋計算ヘルパー
 *
 * `visibleOnly: true` のときはアーカイブ口座を跨いで実配列上の隣接表示口座と直接入れ替える。
 */
export function reorderAccountList(
  accounts: readonly Account[],
  accountId: string,
  direction: "up" | "down",
  visibleOnly: boolean = false,
  now: string = new Date().toISOString(),
): Account[] | null {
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
      if (!sorted[cursor].archived) {
        targetIdx = cursor;
        break;
      }
    }
  }

  if (targetIdx < 0 || targetIdx >= sorted.length) {
    return null;
  }

  const next = [...sorted];
  const temp = next[idx];
  next[idx] = next[targetIdx];
  next[targetIdx] = temp;

  return next.map((acc, index) => ({
    ...safeDeepClone(acc),
    sortOrder: index,
    updatedAt: now,
  }));
}

/** LedgerState 生成時のオプショナル依存注入（ユニットテスト差し替え用） */
export interface LedgerStateOptions {
  database?: MoneyKeeperDatabase;
  settings?: SettingsState;
}

/** 家計簿データのリアクティブ状態クラス */
