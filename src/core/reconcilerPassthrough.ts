/** 非破壊名寄せエンジンの通過枠 3 段チャージおよび決済引き落とし連鎖ステージ（Step 2 / 5） */

import {
  appendUniqueViaAccounts,
  buildAmountBuckets,
  buildTxStepMetaList,
  combineUniqueIds,
  filterViaAccountsForDisplay,
  hasTransferHint,
  pickRicherString,
} from "./reconcilerMatching.ts";
import type {
  ReconcileContext,
  StepCountResult,
  TxStepMeta,
} from "./reconcilerModel.ts";
import {
  AMAZON_ANCHOR_WINDOW_DAYS,
  diffDaysFromMs,
  getTxAccountDisplayName,
  sanitizeDescriptionAgainstPayee,
} from "./reconcilerModel.ts";
import type { Transaction } from "./types.ts";

interface ChargeSearchContext {
  working: readonly Transaction[];
  metaList: readonly TxStepMeta[];
  bucketIndices: readonly number[];
  consumed: ReadonlySet<number>;
}

function findClosestPassthroughMidIndex(
  search: ChargeSearchContext,
  targetIdx: number,
): number {
  const targetMeta = search.metaList[targetIdx]!;
  let bestMidIdx = -1;
  let bestMidDiff = Number.POSITIVE_INFINITY;

  for (const j of search.bucketIndices) {
    if (j === targetIdx || search.consumed.has(j)) continue;
    const cand = search.working[j]!;
    const candMeta = search.metaList[j]!;
    if (
      cand.skipAutoReconcile ||
      cand.type === "transfer" ||
      !candMeta.isMfTransfer ||
      candMeta.signedAmount >= 0
    ) {
      continue;
    }
    if (
      candMeta.accountKey === targetMeta.accountKey ||
      !candMeta.isPassthrough
    ) {
      continue;
    }
    const diff = diffDaysFromMs(targetMeta.dateMs, candMeta.dateMs);
    if (diff <= 1 && diff < bestMidDiff) {
      bestMidDiff = diff;
      bestMidIdx = j;
    }
  }
  return bestMidIdx;
}

function findClosestChargeSourceIndex(
  search: ChargeSearchContext,
  targetIdx: number,
  midIdx: number,
): number {
  const targetKey = search.metaList[targetIdx]!.accountKey;
  const midMeta = search.metaList[midIdx]!;
  let bestSrcIdx = -1;
  let bestSrcDiff = Number.POSITIVE_INFINITY;

  for (const k of search.bucketIndices) {
    if (k === targetIdx || k === midIdx || search.consumed.has(k)) continue;
    const cand = search.working[k]!;
    const candMeta = search.metaList[k]!;
    if (
      cand.skipAutoReconcile ||
      cand.type === "transfer" ||
      !candMeta.isMfTransfer ||
      candMeta.signedAmount >= 0
    ) {
      continue;
    }
    if (
      candMeta.accountKey === targetKey ||
      candMeta.accountKey === midMeta.accountKey
    ) {
      continue;
    }
    if (midMeta.linkedAccountId) {
      if (cand.accountId !== midMeta.linkedAccountId) continue;
    } else if (candMeta.isPassthrough) {
      continue;
    }
    const diff = diffDaysFromMs(midMeta.dateMs, candMeta.dateMs);
    if (diff <= 1 && diff < bestSrcDiff) {
      bestSrcDiff = diff;
      bestSrcIdx = k;
    }
  }
  return bestSrcIdx;
}

function buildPassthroughChargeTransfer(
  hops: { srcOut: Transaction; midOut: Transaction; targetIn: Transaction },
  amount: number,
  ctx: ReconcileContext,
): Transaction {
  const { srcOut, midOut, targetIn } = hops;
  const viaName = getTxAccountDisplayName(
    midOut,
    ctx.accountsById,
    ctx.rawEventsById,
  );
  const viaNote = `経由: ${viaName}`;
  const mergedPayee =
    pickRicherString(
      pickRicherString(targetIn.payee, midOut.payee),
      srcOut.payee,
    ) || "口座間振替";
  const baseDesc = sanitizeDescriptionAgainstPayee(
    mergedPayee,
    pickRicherString(
      pickRicherString(targetIn.description, midOut.description),
      srcOut.description,
    ),
  );
  const mergedDesc = formatDescriptionWithViaNote(baseDesc, viaNote);
  const earliestDate = [srcOut.date, midOut.date, targetIn.date].sort()[0]!;

  return {
    id: srcOut.id,
    date: earliestDate,
    type: "transfer",
    amount,
    accountId: srcOut.accountId,
    toAccountId: targetIn.accountId,
    categoryId: undefined,
    payee: mergedPayee,
    description: mergedDesc,
    rawEventIds: combineUniqueIds(
      srcOut.rawEventIds,
      midOut.rawEventIds,
      targetIn.rawEventIds,
    ),
    reconciliationKind: "transfer_chain",
    reconciliationMeta: {
      viaAccounts: [viaName],
      pattern: "transfer_multi_hop",
    },
    createdAt: srcOut.createdAt,
    updatedAt: ctx.now,
  };
}

function formatDescriptionWithViaNote(
  baseDesc: string,
  viaNote: string,
): string {
  if (baseDesc.includes(viaNote)) {
    return baseDesc;
  }
  return baseDesc ? `${baseDesc}（${viaNote}）` : viaNote;
}

function computeDetailWithdrawalPriority(
  isExactLinkedTarget: boolean,
  isRealAccount: boolean,
): number {
  if (isExactLinkedTarget) return 3;
  return isRealAccount ? 2 : 1;
}
/** Step 2: 通過枠（`isPassthrough`）経由の 3 段チャージチェーン統合 */
export function runStep2PassthroughCharge(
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
  const consumed = new Set<number>();
  const created: Transaction[] = [];

  for (const bucketIndices of amountBuckets.values()) {
    if (bucketIndices.length < 3) continue;
    const search: ChargeSearchContext = {
      working: input,
      metaList,
      bucketIndices,
      consumed,
    };

    for (const i of bucketIndices) {
      if (consumed.has(i)) continue;
      const targetIn = input[i]!;
      const targetMeta = metaList[i]!;
      if (
        targetIn.skipAutoReconcile ||
        targetIn.type === "transfer" ||
        !targetMeta.isMfTransfer ||
        targetMeta.signedAmount <= 0
      ) {
        continue;
      }

      const bestMidIdx = findClosestPassthroughMidIndex(search, i);
      if (bestMidIdx === -1) continue;

      const bestSrcIdx = findClosestChargeSourceIndex(search, i, bestMidIdx);
      if (bestSrcIdx === -1) continue;

      consumed.add(i);
      consumed.add(bestMidIdx);
      consumed.add(bestSrcIdx);
      created.push(
        buildPassthroughChargeTransfer(
          {
            srcOut: input[bestSrcIdx]!,
            midOut: input[bestMidIdx]!,
            targetIn,
          },
          targetMeta.absAmount,
          ctx,
        ),
      );
    }
  }

  const transactions =
    consumed.size > 0
      ? [...input.filter((_, idx) => !consumed.has(idx)), ...created]
      : input;
  return { transactions, mergedCount: created.length };
}

interface DetailChainHopSearch {
  working: readonly Transaction[];
  metaList: readonly TxStepMeta[];
  candidateWithdrawals: readonly number[];
  consumedWithdrawals: ReadonlySet<number>;
}

function findBestDetailWithdrawalIndex(
  search: DetailChainHopSearch,
  expIdx: number,
  params: {
    targetLinkedId: string | null;
    maxWindow: number;
    usedAccountKeys: ReadonlySet<string>;
    firstMatchedIdx: number | null;
  },
): number {
  const expMeta = search.metaList[expIdx]!;
  let bestWIdx = -1;
  let bestDiff = Number.POSITIVE_INFINITY;
  let bestPriority = -1;

  for (const wIdx of search.candidateWithdrawals) {
    if (wIdx === expIdx || search.consumedWithdrawals.has(wIdx)) continue;
    const wTx = search.working[wIdx]!;
    const wMeta = search.metaList[wIdx]!;
    if (params.usedAccountKeys.has(wMeta.accountKey)) continue;

    const isExactLinkedTarget =
      params.targetLinkedId !== null && wTx.accountId === params.targetLinkedId;
    if (!isExactLinkedTarget && !wMeta.isMfTransfer) continue;

    if (params.firstMatchedIdx !== null) {
      const firstMeta = search.metaList[params.firstMatchedIdx]!;
      if (diffDaysFromMs(firstMeta.dateMs, wMeta.dateMs) > 1) continue;
      if (!isExactLinkedTarget && !wMeta.isRealAccount) continue;
    }

    const diff = diffDaysFromMs(expMeta.dateMs, wMeta.dateMs);
    if (diff > params.maxWindow) continue;

    const priority = computeDetailWithdrawalPriority(
      isExactLinkedTarget,
      wMeta.isRealAccount,
    );
    if (
      priority > bestPriority ||
      (priority === bestPriority && diff < bestDiff)
    ) {
      bestDiff = diff;
      bestPriority = priority;
      bestWIdx = wIdx;
    }
  }
  return bestWIdx;
}

function collectMatchedDetailWithdrawals(
  working: readonly Transaction[],
  metaList: readonly TxStepMeta[],
  expIdx: number,
  params: {
    candidateWithdrawals: readonly number[];
    consumedWithdrawals: Set<number>;
    dateWindowDays: number;
  },
): number[] {
  const expMeta = metaList[expIdx]!;
  const maxWindow =
    expMeta.linkBehavior === "merge_detail"
      ? Math.max(params.dateWindowDays, AMAZON_ANCHOR_WINDOW_DAYS)
      : Math.min(params.dateWindowDays, 3);
  const usedAccountKeys = new Set<string>([expMeta.accountKey]);
  const matchedWithdrawals: number[] = [];
  let targetLinkedId = expMeta.linkedAccountId;

  const search: DetailChainHopSearch = {
    working,
    metaList,
    candidateWithdrawals: params.candidateWithdrawals,
    consumedWithdrawals: params.consumedWithdrawals,
  };

  for (let hop = 0; hop < 2; hop++) {
    const bestWIdx = findBestDetailWithdrawalIndex(search, expIdx, {
      targetLinkedId,
      maxWindow,
      usedAccountKeys,
      firstMatchedIdx: matchedWithdrawals[0] ?? null,
    });
    if (bestWIdx === -1) break;

    params.consumedWithdrawals.add(bestWIdx);
    const matchedMeta = metaList[bestWIdx]!;
    usedAccountKeys.add(matchedMeta.accountKey);
    matchedWithdrawals.push(bestWIdx);

    if (matchedMeta.isPassthrough && matchedMeta.linkedAccountId) {
      targetLinkedId = matchedMeta.linkedAccountId;
    } else {
      break;
    }
  }
  return matchedWithdrawals;
}

function buildStep5AmountBuckets(
  working: readonly Transaction[],
  metaList: readonly TxStepMeta[],
): {
  withdrawalBuckets: Map<number, number[]>;
  incomeBuckets: Map<number, number[]>;
} {
  const withdrawalBuckets = new Map<number, number[]>();
  const incomeBuckets = new Map<number, number[]>();

  for (let i = 0; i < working.length; i++) {
    const tx = working[i]!;
    const meta = metaList[i]!;
    if (tx.skipAutoReconcile || tx.amount <= 0) continue;
    if (tx.type === "income") {
      const incBucket = incomeBuckets.get(meta.absAmount) ?? [];
      incBucket.push(i);
      incomeBuckets.set(meta.absAmount, incBucket);
    }
    if (
      tx.type !== "transfer" &&
      meta.signedAmount < 0 &&
      (meta.isMfTransfer || meta.isRealAccount)
    ) {
      const wBucket = withdrawalBuckets.get(meta.absAmount) ?? [];
      wBucket.push(i);
      withdrawalBuckets.set(meta.absAmount, wBucket);
    }
  }
  return { withdrawalBuckets, incomeBuckets };
}

function hasCompetingStep5Income(params: {
  exp: Transaction;
  expMeta: TxStepMeta;
  candidateIncomes: readonly number[];
  working: readonly Transaction[];
  metaList: readonly TxStepMeta[];
  ctx: ReconcileContext;
}): boolean {
  const { exp, expMeta, candidateIncomes, working, metaList, ctx } = params;
  return candidateIncomes.some((incIdx) => {
    const inc = working[incIdx]!;
    return (
      inc.accountId !== exp.accountId &&
      diffDaysFromMs(expMeta.dateMs, metaList[incIdx]!.dateMs) <=
        ctx.dateWindowDays &&
      hasTransferHint(exp, inc, ctx.accountsById, ctx.keywords)
    );
  });
}

function buildStep5MergedExpense(params: {
  exp: Transaction;
  matchedWithdrawals: readonly number[];
  working: readonly Transaction[];
  metaList: readonly TxStepMeta[];
  ctx: ReconcileContext;
}): Transaction {
  const { exp, matchedWithdrawals, working, metaList, ctx } = params;
  const realWIdx = matchedWithdrawals.find(
    (idx) => metaList[idx]!.isRealAccount,
  );
  const primaryW =
    realWIdx !== undefined
      ? working[realWIdx]!
      : working[matchedWithdrawals[matchedWithdrawals.length - 1]!]!;
  const wTxs = matchedWithdrawals.map((idx) => working[idx]!);
  const resolvedAccountId = primaryW.accountId ?? exp.accountId;
  const primaryAccountName = resolvedAccountId
    ? (ctx.accountsById.get(resolvedAccountId)?.name ?? "")
    : "";

  const rawViaNames = [
    ...wTxs.map((w) =>
      getTxAccountDisplayName(w, ctx.accountsById, ctx.rawEventsById),
    ),
    getTxAccountDisplayName(exp, ctx.accountsById, ctx.rawEventsById),
  ];
  const viaNames = filterViaAccountsForDisplay(primaryAccountName, rawViaNames);

  return {
    ...exp,
    accountId: resolvedAccountId,
    rawEventIds: combineUniqueIds(
      exp.rawEventIds,
      ...wTxs.map((w) => w.rawEventIds),
    ),
    reconciliationKind: "transfer_chain",
    reconciliationMeta: {
      ...exp.reconciliationMeta,
      viaAccounts: appendUniqueViaAccounts(
        exp.reconciliationMeta?.viaAccounts,
        viaNames,
      ),
      pattern: exp.reconciliationMeta?.pattern ?? "debit_chain",
    },
    updatedAt: ctx.now,
  };
}

/** Step 5: `linkBehavior: "merge_detail"` / 通過枠口座の決済引き落とし連鎖統合 */
export function runStep5MergeDetailChain(
  input: Transaction[],
  ctx: ReconcileContext,
): StepCountResult {
  const working = [...input];
  const metaList = buildTxStepMetaList(
    working,
    ctx.rawEventsById,
    ctx.accountsById,
    ctx.accountCategoriesById,
  );
  const consumedWithdrawals = new Set<number>();
  const { withdrawalBuckets, incomeBuckets } = buildStep5AmountBuckets(
    working,
    metaList,
  );

  let mergedCount = 0;
  for (let i = 0; i < working.length; i++) {
    const exp = working[i]!;
    const expMeta = metaList[i]!;
    if (
      exp.skipAutoReconcile ||
      exp.type !== "expense" ||
      exp.amount <= 0 ||
      expMeta.isMfTransfer ||
      (!expMeta.isPassthrough && exp.accountId !== null)
    ) {
      continue;
    }

    const candidateIncomes = incomeBuckets.get(expMeta.absAmount) ?? [];
    if (
      hasCompetingStep5Income({
        exp,
        expMeta,
        candidateIncomes,
        working,
        metaList,
        ctx,
      })
    ) {
      continue;
    }

    const candidateWithdrawals = withdrawalBuckets.get(expMeta.absAmount);
    if (!candidateWithdrawals || candidateWithdrawals.length === 0) continue;

    const matchedWithdrawals = collectMatchedDetailWithdrawals(
      working,
      metaList,
      i,
      {
        candidateWithdrawals,
        consumedWithdrawals,
        dateWindowDays: ctx.dateWindowDays,
      },
    );
    if (matchedWithdrawals.length === 0) continue;

    working[i] = buildStep5MergedExpense({
      exp,
      matchedWithdrawals,
      working,
      metaList,
      ctx,
    });
    mergedCount += 1;
  }

  const transactions =
    consumedWithdrawals.size > 0
      ? working.filter((_, idx) => !consumedWithdrawals.has(idx))
      : working;
  return { transactions, mergedCount };
}
