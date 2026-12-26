/**
 * 家計簿台帳の取引作成・編集・手動分割・手動統合・全体再名寄せドメインサービス
 */

import type { MoneyKeeperDatabase } from "./db.ts";
import type { ManualTransactionInput } from "./ledgerCatalog.ts";
import { clonePlainValue } from "./ledgerCatalog.ts";
import {
  mergeTransactions,
  reconcileTransactions,
  splitTransaction,
} from "./reconciler.ts";
import type {
  Account,
  AccountCategory,
  Category,
  RawEvent,
  Transaction,
} from "./types.ts";

/** 手動入力から生ログ（RawEvent）と統合済み取引（Transaction）を同時生成して永続化する */
export async function createManualTransactionRecord(
  database: MoneyKeeperDatabase,
  state: {
    readonly rawEvents: readonly RawEvent[];
    readonly transactions: readonly Transaction[];
  },
  input: ManualTransactionInput,
): Promise<{
  transaction: Transaction;
  rawEvents: RawEvent[];
  transactions: Transaction[];
}> {
  const now = new Date().toISOString();
  const txId = crypto.randomUUID();
  const rawEventId = crypto.randomUUID();
  const normalizedAmount = Math.abs(input.amount);
  const trimmedPayee = input.payee.trim();
  const trimmedDescription = input.description.trim();

  const rawEvent: RawEvent = {
    id: rawEventId,
    source: "manual",
    externalId: null,
    importedAt: now,
    occurredDate: input.date,
    amount: input.type === "expense" ? -normalizedAmount : normalizedAmount,
    description: trimmedDescription,
    payee: trimmedPayee || undefined,
    accountId: input.accountId,
    payload: {
      type: input.type,
      toAccountId: input.toAccountId,
      categoryId: input.categoryId,
    },
  };

  const transaction: Transaction = {
    id: txId,
    date: input.date,
    type: input.type,
    amount: normalizedAmount,
    accountId: input.accountId,
    toAccountId: input.type === "transfer" ? input.toAccountId : undefined,
    categoryId: input.type === "transfer" ? undefined : input.categoryId,
    payee: trimmedPayee,
    description: trimmedDescription,
    rawEventIds: [rawEventId],
    createdAt: now,
    updatedAt: now,
  };

  await database.transaction(
    "rw",
    [database.rawEvents, database.transactions],
    async () => {
      await database.rawEvents.add(rawEvent);
      await database.transactions.add(transaction);
    },
  );

  return {
    transaction,
    rawEvents: [rawEvent, ...state.rawEvents],
    transactions: [transaction, ...state.transactions],
  };
}

/** 既存取引を編集・更新する（元の生ログ `RawEvent` 群は非破壊で保持する） */
export async function updateTransactionRecord(
  database: MoneyKeeperDatabase,
  state: {
    readonly transactions: readonly Transaction[];
    readonly transactionsById: ReadonlyMap<string, Transaction>;
  },
  transactionId: string,
  input: ManualTransactionInput,
): Promise<{ transaction: Transaction; transactions: Transaction[] }> {
  const existing = state.transactionsById.get(transactionId);
  if (!existing) {
    throw new Error("更新対象の取引が見つかりません。");
  }

  const now = new Date().toISOString();
  const updated: Transaction = {
    ...clonePlainValue(existing),
    date: input.date,
    type: input.type,
    amount: Math.abs(input.amount),
    accountId: input.accountId,
    toAccountId: input.type === "transfer" ? input.toAccountId : undefined,
    categoryId: input.type === "transfer" ? undefined : input.categoryId,
    payee: input.payee.trim(),
    description: input.description.trim(),
    userEdited: true,
    updatedAt: now,
  };

  await database.transactions.put(clonePlainValue(updated));
  const next = state.transactions.slice();
  const idx = next.findIndex((tx) => tx.id === transactionId);
  if (idx >= 0) {
    next[idx] = updated;
  }
  return { transaction: updated, transactions: next };
}

/** 既存取引のカテゴリ・メモだけを素早く単一差分更新する */
export async function quickUpdateTransactionRecord(
  database: MoneyKeeperDatabase,
  state: {
    readonly transactions: readonly Transaction[];
    readonly transactionsById: ReadonlyMap<string, Transaction>;
  },
  transactionId: string,
  patch: { categoryId?: string; description?: string },
): Promise<{ transaction: Transaction; transactions: Transaction[] }> {
  const existing = state.transactionsById.get(transactionId);
  if (!existing) {
    throw new Error("更新対象の取引が見つかりません。");
  }
  const now = new Date().toISOString();
  let nextCategoryId: string | undefined;
  if (existing.type !== "transfer") {
    nextCategoryId =
      patch.categoryId !== undefined
        ? patch.categoryId || undefined
        : existing.categoryId;
  }
  const updated: Transaction = {
    ...clonePlainValue(existing),
    categoryId: nextCategoryId,
    description:
      patch.description !== undefined
        ? patch.description.trim()
        : existing.description,
    userEdited: true,
    updatedAt: now,
  };
  await database.transactions.put(clonePlainValue(updated));
  const next = state.transactions.slice();
  const idx = next.findIndex((tx) => tx.id === transactionId);
  if (idx >= 0) {
    next[idx] = updated;
  }
  return { transaction: updated, transactions: next };
}

/** 統合された取引を手動解除し、元の各 `RawEvent` 単位の取引へ分割永続化する */
export async function splitTransactionRecord(
  database: MoneyKeeperDatabase,
  state: {
    readonly transactions: readonly Transaction[];
    readonly rawEvents: readonly RawEvent[];
    readonly categories: readonly Category[];
  },
  transactionId: string,
): Promise<{ splitted: Transaction[]; transactions: Transaction[] }> {
  const target = state.transactions.find((tx) => tx.id === transactionId);
  if (!target) {
    throw new Error("分割対象の取引が見つかりません。");
  }

  const snapshotTx = clonePlainValue(target);
  const snapshotRawMap = new Map(
    state.rawEvents.map((ev) => [ev.id, clonePlainValue(ev)]),
  );

  const splitted = splitTransaction(snapshotTx, snapshotRawMap, {
    categories: clonePlainValue(state.categories),
  });

  await database.transaction("rw", [database.transactions], async () => {
    await database.transactions.delete(transactionId);
    await database.transactions.bulkPut(clonePlainValue(splitted));
  });

  return {
    splitted,
    transactions: [
      ...splitted,
      ...state.transactions.filter((tx) => tx.id !== transactionId),
    ],
  };
}

/** 選択された複数取引を手動で 1 件へ統合し永続化する */
export async function mergeTransactionRecords(
  database: MoneyKeeperDatabase,
  currentTransactions: readonly Transaction[],
  transactionIds: readonly string[],
  asTransfer: boolean = false,
): Promise<{ merged: Transaction; transactions: Transaction[] }> {
  const idSet = new Set(transactionIds);
  const targets = currentTransactions
    .filter((tx) => idSet.has(tx.id))
    .map((tx) => clonePlainValue(tx));

  if (targets.length < 2) {
    throw new Error("統合するには 2 件以上の取引を選択してください。");
  }

  const merged = mergeTransactions(targets, { asTransfer });
  const removeIds = targets.map((tx) => tx.id).filter((id) => id !== merged.id);

  await database.transaction("rw", [database.transactions], async () => {
    if (removeIds.length > 0) {
      await database.transactions.bulkDelete(removeIds);
    }
    await database.transactions.put(clonePlainValue(merged));
  });

  return {
    merged,
    transactions: [
      merged,
      ...currentTransactions.filter((tx) => !idSet.has(tx.id)),
    ],
  };
}

/** 既存取引全体に対して重複名寄せ・振替チェーン統合を実行して永続化する */
export async function reconcileAllTransactionRecords(
  database: MoneyKeeperDatabase,
  state: {
    readonly transactions: readonly Transaction[];
    readonly rawEvents: readonly RawEvent[];
    readonly accounts: readonly Account[];
    readonly accountCategories: readonly AccountCategory[];
    readonly categories: readonly Category[];
  },
): Promise<{
  transactions: Transaction[];
  duplicatesMergedCount: number;
  transferChainsMergedCount: number;
}> {
  const snapshotTxs = clonePlainValue(state.transactions);
  const snapshotAccounts = clonePlainValue(state.accounts);
  const snapshotAccountCategories = clonePlainValue(state.accountCategories);
  const snapshotCategories = clonePlainValue(state.categories);
  const rawMap = new Map(
    state.rawEvents.map((ev) => [ev.id, clonePlainValue(ev)]),
  );

  const result = reconcileTransactions(snapshotTxs, rawMap, {
    accounts: snapshotAccounts,
    accountCategories: snapshotAccountCategories,
    categories: snapshotCategories,
  });

  await database.transaction("rw", [database.transactions], async () => {
    await database.transactions.clear();
    if (result.transactions.length > 0) {
      await database.transactions.bulkPut(clonePlainValue(result.transactions));
    }
  });

  return {
    transactions: result.transactions,
    duplicatesMergedCount: result.duplicatesMergedCount,
    transferChainsMergedCount: result.transferChainsMergedCount,
  };
}
