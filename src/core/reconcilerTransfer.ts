/** 非破壊名寄せエンジンの重複統合および振替ペア・多段振替・片側振替ステージ（Step 1 / 3 / 6 / 7 / 8） */

import {
  appendUniqueViaAccounts,
  buildAmountBuckets,
  buildTxStepMetaList,
  combineUniqueIds,
  hasTransferHint,
  isDuplicatePair,
  pickRicherString,
} from "./reconcilerMatching.ts";
import type {
  ReconcileContext,
  StepCountResult,
  TxStepMeta,
} from "./reconcilerModel.ts";
import {
  diffDaysFromMs,
  getTxSignedAmount,
  isMfTransferTx,
  parseIsoDateMs,
  sanitizeDescriptionAgainstPayee,
  sharesRawEventOrExternalId,
} from "./reconcilerModel.ts";
import type { Transaction, TransactionReconciliationMeta } from "./types.ts";

function mergeDuplicateCandidate(
  current: Transaction,
  candidate: Transaction,
  now: string,
): Transaction {
  const nextPayee = pickRicherString(current.payee, candidate.payee);
  const nextDesc = sanitizeDescriptionAgainstPayee(
    nextPayee,
    pickRicherString(current.description, candidate.description),
  );
  const nextDate =
    current.date <= candidate.date ? current.date : candidate.date;
  return {
    ...current,
    date: nextDate,
    categoryId: current.categoryId ?? candidate.categoryId,
    subCategory: current.subCategory ?? candidate.subCategory,
    payee: nextPayee,
    description: nextDesc,
    rawEventIds: combineUniqueIds(current.rawEventIds, candidate.rawEventIds),
    reconciliationKind: current.skipAutoReconcile
      ? current.reconciliationKind
      : "duplicate",
    updatedAt: now,
  };
}

/** Step 1: 同一決済の重複明細名寄せ（金額バケット索引化・同一ソース別 externalId は統合禁止） */
export function runStep1Duplicates(
  input: Transaction[],
  ctx: ReconcileContext,
): StepCountResult {
  const metaList = buildTxStepMetaList(
    input,
    ctx.rawEventsById,
    ctx.accountsById,
    ctx.accountCategoriesById,
  );
  const amountBuckets = buildAmountBuckets(input);
  const slots: Array<Transaction | null> = [...input];
  const consumedDup = new Set<number>();
  let duplicatesMergedCount = 0;

  for (const bucketIndices of amountBuckets.values()) {
    if (bucketIndices.length < 2) continue;

    for (let aPos = 0; aPos < bucketIndices.length; aPos++) {
      const i = bucketIndices[aPos]!;
      if (consumedDup.has(i)) continue;

      let current = slots[i] as Transaction;
      let currentDateMs = metaList[i]!.dateMs;
      const currentIsMf = metaList[i]!.isMfTransfer;

      for (let bPos = aPos + 1; bPos < bucketIndices.length; bPos++) {
        const j = bucketIndices[bPos]!;
        if (consumedDup.has(j)) continue;
        const candidate = slots[j] as Transaction;
        const exactRawDup = sharesRawEventOrExternalId(
          current,
          candidate,
          ctx.rawEventsById,
        );
        if (
          !exactRawDup &&
          (current.skipAutoReconcile || candidate.skipAutoReconcile)
        ) {
          continue;
        }
        if (
          !isDuplicatePair(current, candidate, ctx.rawEventsById, {
            dateWindowDays: ctx.dateWindowDays,
            similarityThreshold: ctx.similarityThreshold,
            precomputed: {
              dateMsA: currentDateMs,
              dateMsB: metaList[j]!.dateMs,
              isMfTransferA: currentIsMf,
              isMfTransferB: metaList[j]!.isMfTransfer,
            },
          })
        ) {
          continue;
        }

        consumedDup.add(j);
        slots[j] = null;
        duplicatesMergedCount += 1;
        current = mergeDuplicateCandidate(current, candidate, ctx.now);
        currentDateMs = parseIsoDateMs(current.date);
      }
      slots[i] = current;
    }
  }

  return {
    transactions: slots.filter((tx): tx is Transaction => tx !== null),
    mergedCount: duplicatesMergedCount,
  };
}

function buildTransferPairRecord(
  txOut: Transaction,
  txIn: Transaction,
  now: string,
): Transaction {
  const mergedPayee = pickRicherString(txOut.payee, txIn.payee) || "口座間振替";
  const mergedDesc = sanitizeDescriptionAgainstPayee(
    mergedPayee,
    pickRicherString(txOut.description, txIn.description),
  );
  return {
    id: txOut.id,
    date: txOut.date <= txIn.date ? txOut.date : txIn.date,
    type: "transfer",
    amount: Math.abs(txOut.amount),
    accountId: txOut.accountId,
    toAccountId: txIn.accountId,
    categoryId: undefined,
    payee: mergedPayee,
    description: mergedDesc,
    rawEventIds: combineUniqueIds(txOut.rawEventIds, txIn.rawEventIds),
    reconciliationKind: "transfer_chain",
    reconciliationMeta: { pattern: "transfer_pair" },
    createdAt: txOut.createdAt,
    updatedAt: now,
  };
}

interface TransferBucketSearch {
  working: readonly Transaction[];
  metaList: readonly TxStepMeta[];
  bucketIndices: readonly number[];
  consumed: ReadonlySet<number>;
}

function findExplicitTransferPartnerIndex(
  search: TransferBucketSearch,
  aPos: number,
  dateWindowDays: number,
): number {
  const i = search.bucketIndices[aPos]!;
  const txA = search.working[i]!;
  const metaA = search.metaList[i]!;
  let matchedIdx = -1;
  let bestDiff = Number.POSITIVE_INFINITY;

  for (let bPos = aPos + 1; bPos < search.bucketIndices.length; bPos++) {
    const j = search.bucketIndices[bPos]!;
    if (search.consumed.has(j)) continue;
    const txB = search.working[j]!;
    const metaB = search.metaList[j]!;
    if (txB.skipAutoReconcile || txB.type === "transfer") continue;
    if (metaA.signedAmount + metaB.signedAmount !== 0) continue;
    if (
      metaA.accountKey === metaB.accountKey &&
      metaA.accountKey !== "unlinked"
    ) {
      continue;
    }

    const isExplicitMfPair = metaA.isMfTransfer && metaB.isMfTransfer;
    const isDeclaredAutoTransfer =
      (metaA.linkBehavior === "auto_transfer" &&
        metaA.linkedAccountId !== null &&
        txB.accountId === metaA.linkedAccountId) ||
      (metaB.linkBehavior === "auto_transfer" &&
        metaB.linkedAccountId !== null &&
        txA.accountId === metaB.linkedAccountId);
    if (!isExplicitMfPair && !isDeclaredAutoTransfer) continue;

    const diffDays = diffDaysFromMs(metaA.dateMs, metaB.dateMs);
    const maxDays = isDeclaredAutoTransfer ? dateWindowDays : 1;
    if (diffDays <= maxDays && diffDays < bestDiff) {
      bestDiff = diffDays;
      matchedIdx = j;
    }
  }
  return matchedIdx;
}

/** Step 3: 明示的な `振替=1` 口座間振替ペアおよび `linkBehavior: "auto_transfer"` 連動ペア統合 */
export function runStep3ExplicitTransferPairs(
  input: Transaction[],
  ctx: ReconcileContext,
): StepCountResult {
  const metaList = buildTxStepMetaList(
    input,
    ctx.rawEventsById,
    ctx.accountsById,
    ctx.accountCategoriesById,
  );
  const amountBuckets = buildAmountBuckets(input);
  const consumedPair = new Set<number>();
  const createdPairs: Transaction[] = [];

  for (const bucketIndices of amountBuckets.values()) {
    if (bucketIndices.length < 2) continue;
    const search: TransferBucketSearch = {
      working: input,
      metaList,
      bucketIndices,
      consumed: consumedPair,
    };

    for (let aPos = 0; aPos < bucketIndices.length; aPos++) {
      const i = bucketIndices[aPos]!;
      if (consumedPair.has(i)) continue;
      const txA = input[i]!;
      const metaA = metaList[i]!;
      if (
        txA.skipAutoReconcile ||
        txA.type === "transfer" ||
        metaA.signedAmount === 0
      ) {
        continue;
      }

      const matchedIdx = findExplicitTransferPartnerIndex(
        search,
        aPos,
        ctx.dateWindowDays,
      );
      if (matchedIdx === -1) continue;

      consumedPair.add(i);
      consumedPair.add(matchedIdx);
      const txB = input[matchedIdx]!;
      const txOut = metaA.signedAmount < 0 ? txA : txB;
      const txIn = metaA.signedAmount > 0 ? txA : txB;
      createdPairs.push(buildTransferPairRecord(txOut, txIn, ctx.now));
    }
  }

  const transactions =
    consumedPair.size > 0
      ? [...input.filter((_, idx) => !consumedPair.has(idx)), ...createdPairs]
      : input;
  return { transactions, mergedCount: createdPairs.length };
}

function findKeywordTransferPartnerIndex(
  search: TransferBucketSearch,
  aPos: number,
  ctx: ReconcileContext,
): number {
  const i = search.bucketIndices[aPos]!;
  const txA = search.working[i]!;
  const metaA = search.metaList[i]!;
  let matchedIdx = -1;
  let bestScore = -1;

  for (let bPos = aPos + 1; bPos < search.bucketIndices.length; bPos++) {
    const j = search.bucketIndices[bPos]!;
    if (search.consumed.has(j)) continue;
    const txB = search.working[j]!;
    const metaB = search.metaList[j]!;
    if (
      txB.skipAutoReconcile ||
      txB.type === "transfer" ||
      metaB.isMfTransfer
    ) {
      continue;
    }
    if (txA.type === txB.type || txA.accountId === txB.accountId) continue;

    const diffDays = diffDaysFromMs(metaA.dateMs, metaB.dateMs);
    if (diffDays > ctx.dateWindowDays) continue;

    const txOut = txA.type === "expense" ? txA : txB;
    const txIn = txA.type === "income" ? txA : txB;
    if (!hasTransferHint(txOut, txIn, ctx.accountsById, ctx.keywords)) continue;

    const score = 100 - diffDays;
    if (score > bestScore) {
      bestScore = score;
      matchedIdx = j;
    }
  }
  return matchedIdx;
}

/** Step 6: 残余に対するキーワード推定による振替ペア統合 */
export function runStep6KeywordTransferPairs(
  input: Transaction[],
  ctx: ReconcileContext,
): StepCountResult {
  const metaList = buildTxStepMetaList(
    input,
    ctx.rawEventsById,
    ctx.accountsById,
    ctx.accountCategoriesById,
  );
  const amountBuckets = buildAmountBuckets(input);
  const consumedPair = new Set<number>();
  const createdPairs: Transaction[] = [];

  for (const bucketIndices of amountBuckets.values()) {
    if (bucketIndices.length < 2) continue;
    const search: TransferBucketSearch = {
      working: input,
      metaList,
      bucketIndices,
      consumed: consumedPair,
    };

    for (let aPos = 0; aPos < bucketIndices.length; aPos++) {
      const i = bucketIndices[aPos]!;
      if (consumedPair.has(i)) continue;
      const txA = input[i]!;
      const metaA = metaList[i]!;
      if (
        txA.skipAutoReconcile ||
        txA.type === "transfer" ||
        metaA.isMfTransfer
      ) {
        continue;
      }

      const matchedIdx = findKeywordTransferPartnerIndex(search, aPos, ctx);
      if (matchedIdx === -1) continue;

      consumedPair.add(i);
      consumedPair.add(matchedIdx);
      const txB = input[matchedIdx]!;
      const txOut = txA.type === "expense" ? txA : txB;
      const txIn = txA.type === "income" ? txA : txB;
      createdPairs.push(buildTransferPairRecord(txOut, txIn, ctx.now));
    }
  }

  const transactions =
    consumedPair.size > 0
      ? [...input.filter((_, idx) => !consumedPair.has(idx)), ...createdPairs]
      : input;
  return { transactions, mergedCount: createdPairs.length };
}

interface MultiHopSlotsState {
  slots: Array<Transaction | null>;
  dateMsSlots: number[];
  ctx: ReconcileContext;
}

function findNextTransferHopIndex(
  state: MultiHopSlotsState,
  currentIdx: number,
  transferIndices: readonly number[],
): number {
  const current = state.slots[currentIdx];
  if (!current || !current.toAccountId) return -1;

  let bestJ = -1;
  let bestDiffDays = Number.POSITIVE_INFINITY;
  let bestIsForward = false;

  for (const j of transferIndices) {
    if (currentIdx === j) continue;
    const nextHop = state.slots[j];
    if (
      !nextHop ||
      nextHop.skipAutoReconcile ||
      nextHop.type !== "transfer" ||
      !nextHop.toAccountId
    ) {
      continue;
    }
    if (
      current.toAccountId !== nextHop.accountId ||
      current.accountId === nextHop.toAccountId
    ) {
      continue;
    }

    const diffDays = diffDaysFromMs(
      state.dateMsSlots[currentIdx]!,
      state.dateMsSlots[j]!,
    );
    if (diffDays > state.ctx.dateWindowDays) continue;

    const isForward = current.date <= nextHop.date;
    if (
      diffDays < bestDiffDays ||
      (diffDays === bestDiffDays && isForward && !bestIsForward)
    ) {
      bestDiffDays = diffDays;
      bestIsForward = isForward;
      bestJ = j;
    }
  }
  return bestJ;
}

function mergeTwoTransferHops(
  current: Transaction,
  nextHop: Transaction,
  ctx: ReconcileContext,
): Transaction {
  const midId = current.toAccountId ?? "";
  const viaName = ctx.accountsById.get(midId)?.name ?? midId;
  const viaNote = `経由: ${viaName}`;
  const mergedPayee = pickRicherString(current.payee, nextHop.payee);
  const baseDesc = sanitizeDescriptionAgainstPayee(
    mergedPayee,
    pickRicherString(current.description, nextHop.description),
  );
  let mergedDesc = viaNote;
  if (baseDesc.includes(viaNote)) {
    mergedDesc = baseDesc;
  } else if (baseDesc) {
    mergedDesc = `${baseDesc}（${viaNote}）`;
  }
  const nextDate = current.date <= nextHop.date ? current.date : nextHop.date;

  return {
    ...current,
    date: nextDate,
    toAccountId: nextHop.toAccountId,
    payee: mergedPayee,
    description: mergedDesc,
    rawEventIds: combineUniqueIds(current.rawEventIds, nextHop.rawEventIds),
    reconciliationKind: "transfer_chain",
    reconciliationMeta: {
      ...current.reconciliationMeta,
      viaAccounts: appendUniqueViaAccounts(
        current.reconciliationMeta?.viaAccounts,
        [viaName],
      ),
      pattern: "transfer_multi_hop",
    },
    updatedAt: ctx.now,
  };
}

function runMultiHopMergePass(state: MultiHopSlotsState): number {
  const transferBuckets = new Map<number, number[]>();
  for (let idx = 0; idx < state.slots.length; idx++) {
    const tx = state.slots[idx];
    if (
      tx &&
      !tx.skipAutoReconcile &&
      tx.type === "transfer" &&
      tx.toAccountId
    ) {
      const amt = Math.abs(tx.amount);
      const bucket = transferBuckets.get(amt) ?? [];
      bucket.push(idx);
      transferBuckets.set(amt, bucket);
    }
  }

  let mergedInPass = 0;
  for (const transferIndices of transferBuckets.values()) {
    if (transferIndices.length < 2) continue;
    transferIndices.sort((idxA, idxB) => {
      const txA = state.slots[idxA] as Transaction;
      const txB = state.slots[idxB] as Transaction;
      return txA.date.localeCompare(txB.date) || idxA - idxB;
    });

    for (const i of transferIndices) {
      const current = state.slots[i];
      if (
        !current ||
        current.skipAutoReconcile ||
        current.type !== "transfer" ||
        !current.toAccountId
      ) {
        continue;
      }

      const bestJ = findNextTransferHopIndex(state, i, transferIndices);
      if (bestJ === -1) continue;

      const merged = mergeTwoTransferHops(
        current,
        state.slots[bestJ] as Transaction,
        state.ctx,
      );
      state.slots[i] = merged;
      state.dateMsSlots[i] = parseIsoDateMs(merged.date);
      state.slots[bestJ] = null;
      mergedInPass += 1;
    }
  }
  return mergedInPass;
}

/** Step 7: 多段振替チェーン（A -> B と B -> C を A -> C へ非破壊統合） */
export function runStep7MultiHopTransferChain(
  input: Transaction[],
  ctx: ReconcileContext,
): StepCountResult {
  const state: MultiHopSlotsState = {
    slots: [...input],
    dateMsSlots: input.map((tx) => parseIsoDateMs(tx.date)),
    ctx,
  };
  let totalMerged = 0;

  for (let guard = 0; guard < 32; guard++) {
    const passCount = runMultiHopMergePass(state);
    if (passCount === 0) break;
    totalMerged += passCount;
  }

  return {
    transactions: state.slots.filter((tx): tx is Transaction => tx !== null),
    mergedCount: totalMerged,
  };
}

/** Step 8: 相手不在の単独 `振替=1` 明細を片側振替へ変換（収支集計対象外） */
export function runStep8OrphanSingleTransfers(
  input: Transaction[],
  ctx: ReconcileContext,
): Transaction[] {
  return input.map((tx) => {
    if (
      tx.skipAutoReconcile ||
      tx.type === "transfer" ||
      !isMfTransferTx(tx, ctx.rawEventsById)
    ) {
      return tx;
    }
    const signed = getTxSignedAmount(tx, ctx.rawEventsById);
    const isInflowOnly = signed > 0;
    const meta: TransactionReconciliationMeta = {
      ...tx.reconciliationMeta,
      pattern: "single_transfer",
    };
    return {
      ...tx,
      type: "transfer" as const,
      accountId: isInflowOnly ? null : tx.accountId,
      toAccountId: isInflowOnly ? tx.accountId : undefined,
      categoryId: undefined,
      payee: tx.payee || "片側振替",
      reconciliationMeta: meta,
      updatedAt: ctx.now,
    };
  });
}
