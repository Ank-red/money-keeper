/**
 * 非破壊名寄せエンジンの後半段階（Step 5〜8: デビット連鎖・キーワード振替・多段振替・単独振替）
 */

import type { Transaction, TransactionReconciliationMeta } from "./types.ts";
import type { ReconcileContext } from "./reconcilerHelpers.ts";
import {
  AMAZON_ANCHOR_WINDOW_DAYS,
  diffDaysFromMs,
  getTxAccountDisplayName,
  getTxSignedAmount,
  isMfTransferTx,
  parseIsoDateMs,
  sanitizeDescriptionAgainstPayee,
} from "./reconcilerHelpers.ts";
import {
  appendUniqueViaAccounts,
  buildAmountBuckets,
  buildTxStepMetaList,
  combineUniqueIds,
  filterViaAccountsForDisplay,
  hasTransferHint,
  pickRicherString,
} from "./reconcilerMatching.ts";
import type { StepCountResult } from "./reconcilerStepsEarly.ts";

/** Step 5: `linkBehavior: "merge_detail"` / 通過枠口座の決済引き落とし連鎖統合 */
export function runStep5MergeDetailChain(
  input: Transaction[],
  ctx: ReconcileContext,
): StepCountResult {
  const {
    rawEventsById,
    dateWindowDays,
    keywords,
    now,
    accountsById,
    accountCategoriesById,
  } = ctx;
  let working = input;
  let transferChainsMergedCount = 0;
  const metaList = buildTxStepMetaList(
    working,
    rawEventsById,
    accountsById,
    accountCategoriesById,
  );
  const consumedWithdrawals = new Set<number>();
  const withdrawalBuckets = new Map<number, number[]>();
  const incomeBuckets = new Map<number, number[]>();

  for (let i = 0; i < working.length; i++) {
    const tx = working[i];
    const meta = metaList[i];
    if (!tx.skipAutoReconcile && tx.type === "income" && tx.amount > 0) {
      let incBucket = incomeBuckets.get(meta.absAmount);
      if (!incBucket) {
        incBucket = [];
        incomeBuckets.set(meta.absAmount, incBucket);
      }
      incBucket.push(i);
    }
    if (
      !tx.skipAutoReconcile &&
      tx.type !== "transfer" &&
      meta.signedAmount < 0 &&
      tx.amount > 0 &&
      (meta.isMfTransfer || meta.isRealAccount)
    ) {
      let bucket = withdrawalBuckets.get(meta.absAmount);
      if (!bucket) {
        bucket = [];
        withdrawalBuckets.set(meta.absAmount, bucket);
      }
      bucket.push(i);
    }
  }

  for (let i = 0; i < working.length; i++) {
    const exp = working[i];
    const expMeta = metaList[i];
    if (
      exp.skipAutoReconcile ||
      exp.type !== "expense" ||
      exp.amount <= 0 ||
      expMeta.isMfTransfer
    ) {
      continue;
    }

    // 対象は宣言的な通過枠（`showBalance === false` / `linkBehavior === "merge_detail"`）または口座なしのみ
    // 実残高を持つ通常口座の独立した支出が他口座の引き落としを横取りするのを防止する
    const isEligibleDetailSource =
      expMeta.isPassthrough || exp.accountId === null;
    if (!isEligibleDetailSource) {
      continue;
    }

    // 同額の振替先入金（チャージ等）が別口座に存在する場合は、支出マージではなく Step 6/7 の振替ペア統合へ譲る
    const candidateIncomes = incomeBuckets.get(expMeta.absAmount);
    if (candidateIncomes && candidateIncomes.length > 0) {
      const hasMatchingTransferIncome = candidateIncomes.some((incIdx) => {
        const inc = working[incIdx];
        const incMeta = metaList[incIdx];
        if (inc.accountId === exp.accountId) {
          return false;
        }
        if (diffDaysFromMs(expMeta.dateMs, incMeta.dateMs) > dateWindowDays) {
          return false;
        }
        return hasTransferHint(exp, inc, accountsById, keywords);
      });
      if (hasMatchingTransferIncome) {
        continue;
      }
    }

    const candidateWithdrawals = withdrawalBuckets.get(expMeta.absAmount);
    if (!candidateWithdrawals || candidateWithdrawals.length === 0) {
      continue;
    }

    const maxWindow =
      expMeta.linkBehavior === "merge_detail"
        ? Math.max(dateWindowDays, AMAZON_ANCHOR_WINDOW_DAYS)
        : Math.min(dateWindowDays, 3);
    const expAccKey = expMeta.accountKey;
    const usedAccountKeys = new Set<string>([expAccKey]);
    const matchedWithdrawals: number[] = [];

    // 最大 2 ホップ（例: EC 通過枠 -> デビット通過枠 -> 実口座）まで 1 対 1 消費で統合
    let targetLinkedId = expMeta.linkedAccountId;
    for (let hop = 0; hop < 2; hop++) {
      let bestWIdx = -1;
      let bestDiff = Number.POSITIVE_INFINITY;
      let bestPriority = -1;

      for (const wIdx of candidateWithdrawals) {
        if (wIdx === i || consumedWithdrawals.has(wIdx)) {
          continue;
        }
        const wTx = working[wIdx];
        const wMeta = metaList[wIdx];
        if (usedAccountKeys.has(wMeta.accountKey)) {
          continue;
        }

        const isExactLinkedTarget =
          targetLinkedId !== null && wTx.accountId === targetLinkedId;
        // `linkedAccountId` が指定されている場合は、連動先一致または振替=1 を許可。
        // 連動先未指定の通過枠・口座なしは `振替=1` のみ対象とする（通常の他口座支出を誤統合しない）
        if (!isExactLinkedTarget && !wMeta.isMfTransfer) {
          continue;
        }

        if (matchedWithdrawals.length > 0) {
          const firstMeta = metaList[matchedWithdrawals[0]];
          if (diffDaysFromMs(firstMeta.dateMs, wMeta.dateMs) > 1) {
            continue;
          }
          if (!isExactLinkedTarget && !wMeta.isRealAccount) {
            continue;
          }
        }

        const diff = diffDaysFromMs(expMeta.dateMs, wMeta.dateMs);
        if (diff > maxWindow) {
          continue;
        }
        const priority = isExactLinkedTarget ? 3 : wMeta.isRealAccount ? 2 : 1;
        if (
          priority > bestPriority ||
          (priority === bestPriority && diff < bestDiff)
        ) {
          bestDiff = diff;
          bestPriority = priority;
          bestWIdx = wIdx;
        }
      }

      if (bestWIdx === -1) {
        break;
      }
      consumedWithdrawals.add(bestWIdx);
      usedAccountKeys.add(metaList[bestWIdx].accountKey);
      matchedWithdrawals.push(bestWIdx);
      // 1 ホップ目がさらに別の連動先を持つ通過枠であれば 2 ホップ目のターゲットを連鎖
      if (
        metaList[bestWIdx].isPassthrough &&
        metaList[bestWIdx].linkedAccountId
      ) {
        targetLinkedId = metaList[bestWIdx].linkedAccountId;
      } else {
        break;
      }
    }

    if (matchedWithdrawals.length > 0) {
      const realWIdx = matchedWithdrawals.find(
        (idx) => metaList[idx].isRealAccount,
      );
      const primaryW =
        realWIdx !== undefined
          ? working[realWIdx]
          : working[matchedWithdrawals[matchedWithdrawals.length - 1]];
      const wTxs = matchedWithdrawals.map((idx) => working[idx]);

      const resolvedAccountId = primaryW.accountId ?? exp.accountId;
      const primaryAccountName =
        resolvedAccountId !== null && resolvedAccountId !== undefined
          ? (accountsById.get(resolvedAccountId)?.name ?? "")
          : "";

      const rawViaNames = [
        ...wTxs.map((w) =>
          getTxAccountDisplayName(w, accountsById, rawEventsById),
        ),
        getTxAccountDisplayName(exp, accountsById, rawEventsById),
      ];
      const viaNames = filterViaAccountsForDisplay(
        primaryAccountName,
        rawViaNames,
      );

      working[i] = {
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
        updatedAt: now,
      };
      transferChainsMergedCount += 1;
    }
  }

  if (consumedWithdrawals.size > 0) {
    working = working.filter((_, idx) => !consumedWithdrawals.has(idx));
  }
  return { transactions: working, mergedCount: transferChainsMergedCount };
}

/** Step 6: 残余に対するキーワード推定による振替ペア統合 */
export function runStep6KeywordTransferPairs(
  input: Transaction[],
  ctx: ReconcileContext,
): StepCountResult {
  const {
    rawEventsById,
    dateWindowDays,
    keywords,
    now,
    accountsById,
    accountCategoriesById,
  } = ctx;
  let working = input;
  let transferChainsMergedCount = 0;
  const metaList = buildTxStepMetaList(
    working,
    rawEventsById,
    accountsById,
    accountCategoriesById,
  );
  const amountBuckets = buildAmountBuckets(working);
  const consumedPair = new Set<number>();
  const createdPairs: Transaction[] = [];

  for (const bucketIndices of amountBuckets.values()) {
    if (bucketIndices.length < 2) {
      continue;
    }
    for (let aPos = 0; aPos < bucketIndices.length; aPos++) {
      const i = bucketIndices[aPos];
      if (consumedPair.has(i)) {
        continue;
      }
      const txA = working[i];
      const metaA = metaList[i];
      if (
        txA.skipAutoReconcile ||
        txA.type === "transfer" ||
        metaA.isMfTransfer
      ) {
        continue;
      }

      let matchedIdx = -1;
      let bestScore = -1;

      for (let bPos = aPos + 1; bPos < bucketIndices.length; bPos++) {
        const j = bucketIndices[bPos];
        if (consumedPair.has(j)) {
          continue;
        }
        const txB = working[j];
        const metaB = metaList[j];
        if (
          txB.skipAutoReconcile ||
          txB.type === "transfer" ||
          metaB.isMfTransfer
        ) {
          continue;
        }
        if (txA.type === txB.type) {
          continue;
        }
        if (txA.accountId === txB.accountId) {
          continue;
        }

        const diffDays = diffDaysFromMs(metaA.dateMs, metaB.dateMs);
        if (diffDays > dateWindowDays) {
          continue;
        }

        const txOut = txA.type === "expense" ? txA : txB;
        const txIn = txA.type === "income" ? txA : txB;

        if (!hasTransferHint(txOut, txIn, accountsById, keywords)) {
          continue;
        }

        const score = 100 - diffDays;
        if (score > bestScore) {
          bestScore = score;
          matchedIdx = j;
        }
      }

      if (matchedIdx !== -1) {
        consumedPair.add(i);
        consumedPair.add(matchedIdx);
        const txB = working[matchedIdx];
        const txOut = txA.type === "expense" ? txA : txB;
        const txIn = txA.type === "income" ? txA : txB;
        transferChainsMergedCount += 1;

        const mergedPayee =
          pickRicherString(txOut.payee, txIn.payee) || "口座間振替";
        const mergedDesc = sanitizeDescriptionAgainstPayee(
          mergedPayee,
          pickRicherString(txOut.description, txIn.description),
        );

        createdPairs.push({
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
          reconciliationMeta: {
            pattern: "transfer_pair",
          },
          createdAt: txOut.createdAt,
          updatedAt: now,
        });
      }
    }
  }

  if (consumedPair.size > 0) {
    working = [
      ...working.filter((_, idx) => !consumedPair.has(idx)),
      ...createdPairs,
    ];
  }
  return { transactions: working, mergedCount: transferChainsMergedCount };
}

/** Step 7: 多段振替チェーン（A -> B と B -> C を A -> C へ非破壊統合） */
export function runStep7MultiHopTransferChain(
  input: Transaction[],
  ctx: ReconcileContext,
): StepCountResult {
  const { dateWindowDays, now, accountsById } = ctx;
  let working = input;
  let transferChainsMergedCount = 0;
  const slots: Array<Transaction | null> = [...working];
  const dateMsSlots: number[] = working.map((tx) => parseIsoDateMs(tx.date));
  let mergedInPass = true;
  let guard = 0;

  while (mergedInPass && guard < 32) {
    mergedInPass = false;
    guard += 1;

    const transferBuckets = new Map<number, number[]>();
    for (let idx = 0; idx < slots.length; idx++) {
      const tx = slots[idx];
      if (
        tx &&
        !tx.skipAutoReconcile &&
        tx.type === "transfer" &&
        tx.toAccountId
      ) {
        const amt = Math.abs(tx.amount);
        let bucket = transferBuckets.get(amt);
        if (!bucket) {
          bucket = [];
          transferBuckets.set(amt, bucket);
        }
        bucket.push(idx);
      }
    }

    for (const transferIndices of transferBuckets.values()) {
      if (transferIndices.length < 2) {
        continue;
      }
      transferIndices.sort((idxA, idxB) => {
        const txA = slots[idxA] as Transaction;
        const txB = slots[idxB] as Transaction;
        return txA.date.localeCompare(txB.date) || idxA - idxB;
      });

      for (const i of transferIndices) {
        const current = slots[i];
        if (
          !current ||
          current.skipAutoReconcile ||
          current.type !== "transfer" ||
          !current.toAccountId
        ) {
          continue;
        }

        let bestJ = -1;
        let bestDiffDays = Number.POSITIVE_INFINITY;
        let bestIsForward = false;

        for (const j of transferIndices) {
          if (i === j) {
            continue;
          }
          const nextHop = slots[j];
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

          const diffDays = diffDaysFromMs(dateMsSlots[i], dateMsSlots[j]);
          if (diffDays > dateWindowDays) {
            continue;
          }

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

        if (bestJ !== -1) {
          const nextHop = slots[bestJ] as Transaction;
          const viaName =
            accountsById.get(current.toAccountId)?.name ?? current.toAccountId;
          const viaNote = `経由: ${viaName}`;
          const mergedPayee = pickRicherString(current.payee, nextHop.payee);
          const baseDesc = sanitizeDescriptionAgainstPayee(
            mergedPayee,
            pickRicherString(current.description, nextHop.description),
          );
          const mergedDesc = baseDesc.includes(viaNote)
            ? baseDesc
            : baseDesc
              ? `${baseDesc}（${viaNote}）`
              : viaNote;

          const nextDate =
            current.date <= nextHop.date ? current.date : nextHop.date;
          slots[i] = {
            ...current,
            date: nextDate,
            toAccountId: nextHop.toAccountId,
            payee: mergedPayee,
            description: mergedDesc,
            rawEventIds: combineUniqueIds(
              current.rawEventIds,
              nextHop.rawEventIds,
            ),
            reconciliationKind: "transfer_chain",
            reconciliationMeta: {
              ...current.reconciliationMeta,
              viaAccounts: appendUniqueViaAccounts(
                current.reconciliationMeta?.viaAccounts,
                [viaName],
              ),
              pattern: "transfer_multi_hop",
            },
            updatedAt: now,
          };
          dateMsSlots[i] = parseIsoDateMs(nextDate);
          slots[bestJ] = null;
          mergedInPass = true;
          transferChainsMergedCount += 1;
        }
      }
    }
  }

  working = slots.filter((tx): tx is Transaction => tx !== null);
  return { transactions: working, mergedCount: transferChainsMergedCount };
}

/** Step 8: 相手不在の単独 `振替=1` 明細を片側振替へ変換（収支集計対象外） */
export function runStep8OrphanSingleTransfers(
  input: Transaction[],
  ctx: ReconcileContext,
): Transaction[] {
  const { rawEventsById, now } = ctx;
  let working = input;
  working = working.map((tx) => {
    if (
      tx.skipAutoReconcile ||
      tx.type === "transfer" ||
      !isMfTransferTx(tx, rawEventsById)
    ) {
      return tx;
    }
    const signed = getTxSignedAmount(tx, rawEventsById);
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
      updatedAt: now,
    };
  });
  return working;
}
