/**
 * 家計簿台帳の状態管理における Svelte 5 Runes 依存複製ヘルパーと純粋ヘルパー再公開
 */

import {
  buildOrderedCategoriesByKind,
  clonePlainValue,
  compareTransactionsDesc,
  getCurrentYearMonth,
  type ManualTransactionInput,
  reorderAccountList,
  type SaveAccountCategoryInput,
  type SaveAccountInput,
  type SaveBudgetInput,
  type SaveCategoryInput,
  type SaveCustomPageInput,
} from "../core/ledgerHelpers.ts";
import type { MoneyKeeperDatabase } from "../core/db.ts";
import type { SettingsState } from "./settingsState.svelte.ts";

export {
  buildOrderedCategoriesByKind,
  compareTransactionsDesc,
  getCurrentYearMonth,
  type ManualTransactionInput,
  reorderAccountList,
  type SaveAccountCategoryInput,
  type SaveAccountInput,
  type SaveBudgetInput,
  type SaveCategoryInput,
  type SaveCustomPageInput,
};

/**
 * Svelte 5 `$state` Proxy や任意の JS `Proxy` を渡しても `DataCloneError` を起こさず
 * 安全にプレーン値へディープクローンするヘルパー
 */
export function safeDeepClone<T>(value: T): T {
  const snapped = $state.snapshot(value);
  return clonePlainValue(snapped) as T;
}

/** LedgerState 生成時のオプショナル依存注入（ユニットテスト差し替え用） */
export interface LedgerStateOptions {
  database?: MoneyKeeperDatabase;
  settings?: SettingsState;
}
