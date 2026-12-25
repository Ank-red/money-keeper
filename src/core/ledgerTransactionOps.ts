/**
 * 家計簿台帳の取引登録・編集・削除・手動分割／統合・再名寄せ処理モジュール
 */

import type { MoneyKeeperDatabase } from "./db.ts";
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
import {
  clonePlainValue,
  type ManualTransactionInput,
} from "./ledgerHelpers.ts";

/** 取引操作に必要な状態アクセス契約 */
export interface LedgerTransactionOpsContext {
  database: MoneyKeeperDatabase;
  accounts: Account[];
  accountCategories: AccountCategory[];
  categories: Category[];
  rawEvents: RawEvent[];
  readonly rawEventsById: Map<string, RawEvent>;
  transactions: Transaction[];
  readonly transactionsById: Map<string, Transaction>;
  refresh(): Promise<void>;
}

/** 手動入力から生ログ（RawEvent）と統合済み取引（Transaction）を同時生成して永続化する */
export async function addManualTransactionOp(
  ctx: LedgerTransactionOpsContext,
  input: ManualTransactionInput,
): Promise<Transaction> {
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

  await ctx.database.transaction(
    "rw",
    [ctx.database.rawEvents, ctx.database.transactions],
    async () => {
      await ctx.database.rawEvents.add(rawEvent);
      await ctx.database.transactions.add(transaction);
    },
  );

  ctx.rawEvents = [rawEvent, ...ctx.rawEvents];
  ctx.transactions = [transaction, ...ctx.transactions];
  return transaction;
}

/**
 * 既存取引を編集・更新する（元の生ログ `RawEvent` 群は非破壊で保持する）
 */
export async function updateTransactionOp(
  ctx: LedgerTransactionOpsContext,
  transactionId: string,
  input: ManualTransactionInput,
): Promise<Transaction> {
  const existing = ctx.transactionsById.get(transactionId);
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

  await ctx.database.transactions.put(clonePlainValue(updated));
  const idx = ctx.transactions.findIndex((tx) => tx.id === transactionId);
  if (idx >= 0) {
    const next = ctx.transactions.slice();
    next[idx] = updated;
    ctx.transactions = next;
  }
  return updated;
}

/**
 * タイムライン等から既存取引のカテゴリ・メモだけを素早く単一差分更新する
 */
export async function quickUpdateTransactionOp(
  ctx: LedgerTransactionOpsContext,
  transactionId: string,
  patch: { categoryId?: string; description?: string },
): Promise<Transaction> {
  const existing = ctx.transactionsById.get(transactionId);
  if (!existing) {
    throw new Error("更新対象の取引が見つかりません。");
  }
  const now = new Date().toISOString();
  const updated: Transaction = {
    ...clonePlainValue(existing),
    categoryId:
      existing.type === "transfer"
        ? undefined
        : patch.categoryId !== undefined
          ? patch.categoryId || undefined
          : existing.categoryId,
    description:
      patch.description !== undefined
        ? patch.description.trim()
        : existing.description,
    userEdited: true,
    updatedAt: now,
  };
  await ctx.database.transactions.put(clonePlainValue(updated));
  const idx = ctx.transactions.findIndex((tx) => tx.id === transactionId);
  if (idx >= 0) {
    const next = ctx.transactions.slice();
    next[idx] = updated;
    ctx.transactions = next;
  }
  return updated;
}

/** 指定 ID の取引を削除する */
export async function deleteTransactionOp(
  ctx: LedgerTransactionOpsContext,
  transactionId: string,
): Promise<void> {
  await ctx.database.transactions.delete(transactionId);
  ctx.transactions = ctx.transactions.filter((tx) => tx.id !== transactionId);
}

/** 指定取引に紐づく統合元 `RawEvent` 一覧を取得する */
export function getRawEventsForTransactionOp(
  ctx: LedgerTransactionOpsContext,
  tx: Transaction,
): RawEvent[] {
  const map = ctx.rawEventsById;
  return tx.rawEventIds
    .map((id) => map.get(id))
    .filter((ev): ev is RawEvent => ev !== undefined);
}

/**
 * 統合された取引を手動解除し、元の各 `RawEvent` 単位の取引へ分割永続化する
 */
export async function splitTransactionByIdOp(
  ctx: LedgerTransactionOpsContext,
  transactionId: string,
): Promise<Transaction[]> {
  const target = ctx.transactions.find((tx) => tx.id === transactionId);
  if (!target) {
    throw new Error("分割対象の取引が見つかりません。");
  }

  const snapshotTx = clonePlainValue(target);
  const snapshotRawMap = new Map(
    ctx.rawEvents.map((ev) => [ev.id, clonePlainValue(ev)]),
  );

  const splitted = splitTransaction(snapshotTx, snapshotRawMap, {
    categories: clonePlainValue(ctx.categories),
  });

  await ctx.database.transaction(
    "rw",
    [ctx.database.transactions],
    async () => {
      await ctx.database.transactions.delete(transactionId);
      await ctx.database.transactions.bulkPut(clonePlainValue(splitted));
    },
  );

  ctx.transactions = [
    ...splitted,
    ...ctx.transactions.filter((tx) => tx.id !== transactionId),
  ];
  return splitted;
}

/**
 * 選択された複数取引を手動で 1 件へ統合し永続化する
 */
export async function mergeTransactionsByIdsOp(
  ctx: LedgerTransactionOpsContext,
  transactionIds: readonly string[],
  asTransfer: boolean = false,
): Promise<Transaction> {
  const idSet = new Set(transactionIds);
  const targets = ctx.transactions
    .filter((tx) => idSet.has(tx.id))
    .map((tx) => clonePlainValue(tx));

  if (targets.length < 2) {
    throw new Error("統合するには 2 件以上の取引を選択してください。");
  }

  const merged = mergeTransactions(targets, { asTransfer });
  const removeIds = targets.map((tx) => tx.id).filter((id) => id !== merged.id);

  await ctx.database.transaction(
    "rw",
    [ctx.database.transactions],
    async () => {
      if (removeIds.length > 0) {
        await ctx.database.transactions.bulkDelete(removeIds);
      }
      await ctx.database.transactions.put(clonePlainValue(merged));
    },
  );

  ctx.transactions = [
    merged,
    ...ctx.transactions.filter((tx) => !idSet.has(tx.id)),
  ];
  return merged;
}

/**
 * 既存取引全体に対して重複名寄せ・振替チェーン統合を実行する
 */
export async function reconcileExistingTransactionsOp(
  ctx: LedgerTransactionOpsContext,
): Promise<{
  duplicatesMergedCount: number;
  transferChainsMergedCount: number;
}> {
  const snapshotTxs = clonePlainValue(ctx.transactions);
  const snapshotAccounts = clonePlainValue(ctx.accounts);
  const snapshotAccountCategories = clonePlainValue(ctx.accountCategories);
  const snapshotCategories = clonePlainValue(ctx.categories);
  const rawMap = new Map(
    ctx.rawEvents.map((ev) => [ev.id, clonePlainValue(ev)]),
  );

  const result = reconcileTransactions(snapshotTxs, rawMap, {
    accounts: snapshotAccounts,
    accountCategories: snapshotAccountCategories,
    categories: snapshotCategories,
  });

  await ctx.database.transaction(
    "rw",
    [ctx.database.transactions],
    async () => {
      await ctx.database.transactions.clear();
      if (result.transactions.length > 0) {
        await ctx.database.transactions.bulkPut(
          clonePlainValue(result.transactions),
        );
      }
    },
  );

  ctx.transactions = result.transactions;
  return {
    duplicatesMergedCount: result.duplicatesMergedCount,
    transferChainsMergedCount: result.transferChainsMergedCount,
  };
}

/**
 * 既存取引が参照中の `RawEvent.id` および `[source, externalId]` キー集合を軽量取得する
 */
