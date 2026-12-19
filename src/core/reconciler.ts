/**
 * MoneyKeeper 非破壊名寄せ・振替チェーン統合エンジン（公開エントリ＆8 段階オーケストレーター）
 *
 * 1. 同一決済の重複明細名寄せ（Step 1）
 * 2. 通過枠・名目マージ口座経由の 3 段チャージ統合（Step 2）
 * 3. 明示的 `振替=1` ペアおよび `auto_transfer` 連動ペア統合（Step 3）
 * 4. 通過枠内の割引・ポイント明細の 3 段階事前相殺＆実請求額アンカー統合（Step 4）
 * 5. `merge_detail` / 通過枠口座の決済引き落とし連鎖統合（Step 5）
 * 6. キーワード推定による口座間振替ペア統合（Step 6）
 * 7. 多段振替チェーン統合（Step 7）
 * 8. 相手不在の単独 `振替=1` の片側振替化（Step 8）
 */

import type {
  Account,
  AccountCategory,
  RawEvent,
  Transaction,
} from "./types.ts";
import {
  buildSourceExternalIdKey,
  collectActiveImportedRawEventKeys,
  DEFAULT_TRANSFER_KEYWORDS,
  type ImportReconcilePreview,
  type MergeTransactionsOptions,
  type ReconcileContext,
  type ReconcileOptions,
  type ReconcileResult,
  sanitizeDescriptionAgainstPayee,
  type SplitTransactionOptions,
} from "./reconcilerHelpers.ts";
import {
  runStep1Duplicates,
  runStep2PassthroughCharge,
  runStep3ExplicitTransferPairs,
} from "./reconcilerStepsEarly.ts";
import {
  pickRicherString,
  rawEventToTransaction,
} from "./reconcilerMatching.ts";
import { runStep4PassthroughDiscounts } from "./reconcilerStepsDiscount.ts";
import {
  runStep5MergeDetailChain,
  runStep6KeywordTransferPairs,
  runStep7MultiHopTransferChain,
  runStep8OrphanSingleTransfers,
} from "./reconcilerStepsLate.ts";

export {
  type ActiveImportedRawEventKeys,
  buildSourceExternalIdKey,
  calculateDateDiffDays,
  calculateTextSimilarity,
  collectActiveImportedRawEventKeys,
  DEFAULT_TRANSFER_KEYWORDS,
  type ImportReconcilePreview,
  isRawEventAlreadyImported,
  type MergeTransactionsOptions,
  normalizeMerchantText,
  type ReconcileOptions,
  type ReconcileResult,
  type SplitTransactionOptions,
} from "./reconcilerHelpers.ts";
export {
  filterViaAccountsForDisplay,
  findOrphanRawEvents,
  rawEventToTransaction,
  resolveCategoryIdFromHint,
} from "./reconcilerMatching.ts";

/**
 * 取引一覧に対し、8 段階の名寄せ・割引相殺・デビット連鎖・振替統合を実行する（非破壊・純粋関数）
 */
export function reconcileTransactions(
  inputTransactions: readonly Transaction[],
  rawEventsById: ReadonlyMap<string, RawEvent> = new Map(),
  options: ReconcileOptions = {},
): ReconcileResult {
  const ctx: ReconcileContext = {
    rawEventsById,
    dateWindowDays: options.dateWindowDays ?? 3,
    similarityThreshold: options.similarityThreshold ?? 0.5,
    keywords: options.transferKeywords ?? DEFAULT_TRANSFER_KEYWORDS,
    now: options.now ?? new Date().toISOString(),
    accountsById: new Map<string, Account>(
      (options.accounts ?? []).map((a) => [a.id, a]),
    ),
    accountCategoriesById: new Map<string, AccountCategory>(
      (options.accountCategories ?? []).map((c) => [c.id, c]),
    ),
  };

  let working: Transaction[] = inputTransactions.map((tx) => ({
    ...tx,
    rawEventIds: [...tx.rawEventIds],
    reconciliationMeta: tx.reconciliationMeta
      ? {
          ...tx.reconciliationMeta,
          viaAccounts: tx.reconciliationMeta.viaAccounts
            ? [...tx.reconciliationMeta.viaAccounts]
            : undefined,
        }
      : undefined,
  }));
  let duplicatesMergedCount = 0;
  let transferChainsMergedCount = 0;

  const s1 = runStep1Duplicates(working, ctx);
  working = s1.transactions;
  duplicatesMergedCount += s1.mergedCount;

  const s2 = runStep2PassthroughCharge(working, ctx);
  working = s2.transactions;
  transferChainsMergedCount += s2.mergedCount;

  const s3 = runStep3ExplicitTransferPairs(working, ctx);
  working = s3.transactions;
  transferChainsMergedCount += s3.mergedCount;

  const s4 = runStep4PassthroughDiscounts(working, ctx);
  working = s4.transactions;
  transferChainsMergedCount += s4.mergedCount;

  const s5 = runStep5MergeDetailChain(working, ctx);
  working = s5.transactions;
  transferChainsMergedCount += s5.mergedCount;

  const s6 = runStep6KeywordTransferPairs(working, ctx);
  working = s6.transactions;
  transferChainsMergedCount += s6.mergedCount;

  const s7 = runStep7MultiHopTransferChain(working, ctx);
  working = s7.transactions;
  transferChainsMergedCount += s7.mergedCount;

  working = runStep8OrphanSingleTransfers(working, ctx);

  return {
    transactions: working,
    duplicatesMergedCount,
    transferChainsMergedCount,
  };
}

/**
 * 新規 `RawEvent` 群と既存台帳との差分・名寄せ候補をプレビュー計算する
 */
export function previewRawEventImport(
  incomingRawEvents: readonly RawEvent[],
  existingTransactions: readonly Transaction[],
  existingRawEvents: readonly RawEvent[],
  options: ReconcileOptions = {},
): ImportReconcilePreview {
  // 現在有効な取引（splitTransaction 後を含む）が参照している RawEvent ID とその [source, externalId] を重複スキップ対象にする
  // これにより、ユーザーが手動編集した既存取引のカテゴリ・メモを保護しつつ、
  // 取引が手動削除された後に残った孤立 RawEvent は再取り込み救済できる
  const { referencedRawEventIds, activeSourceExtKeys } =
    collectActiveImportedRawEventKeys(existingTransactions, existingRawEvents);

  const acceptedRawEvents: RawEvent[] = [];
  const seenIncomingIds = new Set<string>();
  const seenIncomingSourceExtKeys = new Set<string>();
  let skippedAlreadyImportedCount = 0;

  for (const raw of incomingRawEvents) {
    if (referencedRawEventIds.has(raw.id) || seenIncomingIds.has(raw.id)) {
      skippedAlreadyImportedCount += 1;
      continue;
    }
    const sourceExtKey = buildSourceExternalIdKey(raw.source, raw.externalId);
    if (sourceExtKey) {
      if (
        activeSourceExtKeys.has(sourceExtKey) ||
        seenIncomingSourceExtKeys.has(sourceExtKey)
      ) {
        skippedAlreadyImportedCount += 1;
        continue;
      }
      seenIncomingSourceExtKeys.add(sourceExtKey);
    }
    seenIncomingIds.add(raw.id);
    acceptedRawEvents.push(raw);
  }

  // 新規取り込み対象が 0 件なら既存台帳への再名寄せを行わず即座に空差分を返す
  if (acceptedRawEvents.length === 0) {
    return {
      transactionsToCreate: [],
      transactionsToUpdate: [],
      transactionIdsToRemove: [],
      skippedAlreadyImportedCount,
      duplicatesMergedCount: 0,
      transferChainsMergedCount: 0,
      acceptedRawEvents: [],
    };
  }

  const allRawEventsById = new Map<string, RawEvent>();
  for (const r of existingRawEvents) {
    allRawEventsById.set(r.id, r);
  }
  for (const r of acceptedRawEvents) {
    allRawEventsById.set(r.id, r);
  }

  const incomingTransactions = acceptedRawEvents.map((raw) =>
    rawEventToTransaction(raw, {
      defaultAccountId: options.defaultAccountId,
      categories: options.categories,
      now: options.now,
    }),
  );

  const existingById = new Map(existingTransactions.map((tx) => [tx.id, tx]));
  const combined = [...existingTransactions, ...incomingTransactions];
  const reconciled = reconcileTransactions(combined, allRawEventsById, options);

  const resultIds = new Set(reconciled.transactions.map((tx) => tx.id));
  const transactionsToCreate: Transaction[] = [];
  const transactionsToUpdate: Transaction[] = [];

  for (const tx of reconciled.transactions) {
    const prev = existingById.get(tx.id);
    if (!prev) {
      transactionsToCreate.push(tx);
    } else if (
      prev.updatedAt !== tx.updatedAt ||
      prev.rawEventIds.length !== tx.rawEventIds.length ||
      prev.type !== tx.type ||
      prev.toAccountId !== tx.toAccountId ||
      prev.amount !== tx.amount
    ) {
      transactionsToUpdate.push(tx);
    }
  }

  const transactionIdsToRemove = existingTransactions
    .filter((tx) => !resultIds.has(tx.id))
    .map((tx) => tx.id);

  return {
    transactionsToCreate,
    transactionsToUpdate,
    transactionIdsToRemove,
    skippedAlreadyImportedCount,
    duplicatesMergedCount: reconciled.duplicatesMergedCount,
    transferChainsMergedCount: reconciled.transferChainsMergedCount,
    acceptedRawEvents,
  };
}

/**
 * 統合された取引を手動解除し、元の各 `RawEvent` に基づく個別取引一覧へ分解する
 *
 * 元の `RawEvent` 自体は非破壊で保持され、分解後の取引には `skipAutoReconcile: true` が付与される。
 */
export function splitTransaction(
  transaction: Transaction,
  rawEventsById: ReadonlyMap<string, RawEvent>,
  options: SplitTransactionOptions = {},
): Transaction[] {
  const now = options.now ?? new Date().toISOString();
  const uniqueRawIds = Array.from(new Set(transaction.rawEventIds));
  const resolvedRawEvents = uniqueRawIds
    .map((id) => rawEventsById.get(id))
    .filter((ev): ev is RawEvent => ev !== undefined);

  if (resolvedRawEvents.length <= 1) {
    if (resolvedRawEvents.length === 1) {
      const single = resolvedRawEvents[0];
      return [
        rawEventToTransaction(single, {
          defaultAccountId: options.defaultAccountId ?? transaction.accountId,
          categories: options.categories,
          transactionId: transaction.id,
          now,
          skipAutoReconcile: true,
        }),
      ];
    }
    return [
      {
        ...transaction,
        reconciliationKind: undefined,
        reconciliationMeta: undefined,
        skipAutoReconcile: true,
        updatedAt: now,
      },
    ];
  }

  return resolvedRawEvents.map((raw, index) =>
    rawEventToTransaction(raw, {
      defaultAccountId: options.defaultAccountId ?? transaction.accountId,
      categories: options.categories,
      transactionId: index === 0 ? transaction.id : crypto.randomUUID(),
      now,
      skipAutoReconcile: true,
    }),
  );
}

/**
 * ユーザーが選択した複数取引を手動で 1 件の取引へ再統合する
 */
export function mergeTransactions(
  transactionsToMerge: readonly Transaction[],
  options: MergeTransactionsOptions = {},
): Transaction {
  if (transactionsToMerge.length < 2) {
    throw new Error("手動統合には 2 件以上の取引が必要です。");
  }

  const now = options.now ?? new Date().toISOString();
  const primary =
    (options.primaryId
      ? transactionsToMerge.find((tx) => tx.id === options.primaryId)
      : undefined) ?? transactionsToMerge[0];

  const mergedRawEventIds = Array.from(
    new Set(transactionsToMerge.flatMap((tx) => tx.rawEventIds)),
  );

  let mergedPayee = primary.payee;
  let mergedDescription = primary.description;
  let mergedCategoryId = primary.categoryId;
  let earliestDate = primary.date;

  for (const tx of transactionsToMerge) {
    if (tx.date < earliestDate) {
      earliestDate = tx.date;
    }
    mergedPayee = pickRicherString(mergedPayee, tx.payee);
    mergedDescription = pickRicherString(mergedDescription, tx.description);
    mergedCategoryId = mergedCategoryId ?? tx.categoryId;
  }

  mergedDescription = sanitizeDescriptionAgainstPayee(
    mergedPayee,
    mergedDescription,
  );

  if (options.asTransfer) {
    const outTx =
      transactionsToMerge.find((tx) => tx.type === "expense") ??
      transactionsToMerge[0];
    const inTx =
      transactionsToMerge.find(
        (tx) => tx.id !== outTx.id && tx.accountId !== outTx.accountId,
      ) ??
      transactionsToMerge.find((tx) => tx.id !== outTx.id) ??
      transactionsToMerge[1];

    return {
      id: primary.id,
      date: earliestDate,
      type: "transfer",
      amount: Math.abs(options.amountOverride ?? outTx.amount),
      accountId: outTx.accountId,
      toAccountId: inTx.toAccountId ?? inTx.accountId,
      categoryId: undefined,
      payee: mergedPayee || "口座間振替",
      description: mergedDescription,
      rawEventIds: mergedRawEventIds,
      reconciliationKind: "manual",
      reconciliationMeta: { pattern: "manual" },
      skipAutoReconcile: false,
      createdAt: primary.createdAt,
      updatedAt: now,
    };
  }

  return {
    id: primary.id,
    date: earliestDate,
    type: primary.type,
    amount: Math.abs(options.amountOverride ?? primary.amount),
    accountId: primary.accountId,
    toAccountId: primary.type === "transfer" ? primary.toAccountId : undefined,
    categoryId: primary.type === "transfer" ? undefined : mergedCategoryId,
    subCategory: primary.subCategory,
    payee: mergedPayee,
    description: mergedDescription,
    rawEventIds: mergedRawEventIds,
    reconciliationKind: "manual",
    reconciliationMeta: { pattern: "manual" },
    skipAutoReconcile: false,
    createdAt: primary.createdAt,
    updatedAt: now,
  };
}
