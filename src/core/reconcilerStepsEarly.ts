/**
 * 非破壊名寄せエンジンの前半段階（Step 1〜3: 重複統合・通過枠3段チャージ・明示的振替ペア）
 */

import type { Transaction } from "./types.ts";
import type { ReconcileContext } from "./reconcilerHelpers.ts";
import {
  diffDaysFromMs,
  getTxAccountDisplayName,
  parseIsoDateMs,
  sanitizeDescriptionAgainstPayee,
  sharesRawEventOrExternalId,
} from "./reconcilerHelpers.ts";
import {
  buildAmountBuckets,
  buildTxStepMetaList,
  combineUniqueIds,
  isDuplicatePair,
  pickRicherString,
} from "./reconcilerMatching.ts";

/** 名寄せ各ステップの実行結果（更新後の取引一覧と統合件数） */
export interface StepCountResult {
  transactions: Transaction[];
  mergedCount: number;
}

/** Step 1: 同一決済の重複明細名寄せ（金額バケット索引化・同一ソース別 externalId は統合禁止） */
export function runStep1Duplicates(
  input: Transaction[],
  ctx: ReconcileContext,
): StepCountResult {
  const {
    rawEventsById,
    dateWindowDays,
    similarityThreshold,
    now,
    accountsById,
    accountCategoriesById,
  } = ctx;
  let working = input;
  let duplicatesMergedCount = 0;
  {
    const metaList = buildTxStepMetaList(
      working,
      rawEventsById,
      accountsById,
      accountCategoriesById,
    );
    const amountBuckets = buildAmountBuckets(working);
    const slots: Array<Transaction | null> = [...working];
    const consumedDup = new Set<number>();

    for (const bucketIndices of amountBuckets.values()) {
      if (bucketIndices.length < 2) {
        continue;
      }
      for (let aPos = 0; aPos < bucketIndices.length; aPos++) {
        const i = bucketIndices[aPos];
        if (consumedDup.has(i)) {
          continue;
        }
        let current = slots[i] as Transaction;
        let currentDateMs = metaList[i].dateMs;
        const currentIsMf = metaList[i].isMfTransfer;

        for (let bPos = aPos + 1; bPos < bucketIndices.length; bPos++) {
          const j = bucketIndices[bPos];
          if (consumedDup.has(j)) {
            continue;
          }
          const candidate = slots[j] as Transaction;
          const exactRawDup = sharesRawEventOrExternalId(
            current,
            candidate,
            rawEventsById,
          );
          // 手動分割済み（skipAutoReconcile）取引同士の再自動結合は抑止しつつ、
          // 同一 RawEvent ID / [source, externalId] の二重計上だけは必ず統合防御する
          if (
            !exactRawDup &&
            (current.skipAutoReconcile || candidate.skipAutoReconcile)
          ) {
            continue;
          }
          if (
            isDuplicatePair(
              current,
              candidate,
              rawEventsById,
              dateWindowDays,
              similarityThreshold,
              {
                dateMsA: currentDateMs,
                dateMsB: metaList[j].dateMs,
                isMfTransferA: currentIsMf,
                isMfTransferB: metaList[j].isMfTransfer,
              },
            )
          ) {
            consumedDup.add(j);
            slots[j] = null;
            duplicatesMergedCount += 1;
            const nextPayee = pickRicherString(current.payee, candidate.payee);
            const nextDesc = sanitizeDescriptionAgainstPayee(
              nextPayee,
              pickRicherString(current.description, candidate.description),
            );
            const nextDate =
              current.date <= candidate.date ? current.date : candidate.date;
            current = {
              ...current,
              date: nextDate,
              categoryId: current.categoryId ?? candidate.categoryId,
              subCategory: current.subCategory ?? candidate.subCategory,
              payee: nextPayee,
              description: nextDesc,
              rawEventIds: combineUniqueIds(
                current.rawEventIds,
                candidate.rawEventIds,
              ),
              reconciliationKind: current.skipAutoReconcile
                ? current.reconciliationKind
                : "duplicate",
              updatedAt: now,
            };
            currentDateMs = parseIsoDateMs(nextDate);
          }
        }
        slots[i] = current;
      }
    }

    working = slots.filter((tx): tx is Transaction => tx !== null);
  }
  return { transactions: working, mergedCount: duplicatesMergedCount };
}

/** Step 2: 通過枠（`isPassthrough`）経由の 3 段チャージチェーン統合 */
export function runStep2PassthroughCharge(
  input: Transaction[],
  ctx: ReconcileContext,
): StepCountResult {
  const { rawEventsById, now, accountsById, accountCategoriesById } = ctx;
  let working = input;
  let transferChainsMergedCount = 0;
  const metaList = buildTxStepMetaList(
    working,
    rawEventsById,
    accountsById,
    accountCategoriesById,
  );
  const amountBuckets = buildAmountBuckets(working);
  const consumedMultiHop = new Set<number>();
  const createdMultiHop: Transaction[] = [];

  for (const bucketIndices of amountBuckets.values()) {
    if (bucketIndices.length < 3) {
      continue;
    }
    for (const i of bucketIndices) {
      if (consumedMultiHop.has(i)) {
        continue;
      }
      const targetIn = working[i];
      const targetMeta = metaList[i];
      if (
        targetIn.skipAutoReconcile ||
        targetIn.type === "transfer" ||
        !targetMeta.isMfTransfer ||
        targetMeta.signedAmount <= 0
      ) {
        continue;
      }
      const targetKey = targetMeta.accountKey;
      const amount = targetMeta.absAmount;

      // 中継の通過枠出金（-X, 振替=1, isPassthrough）を探す
      let bestMidIdx = -1;
      let bestMidDiff = Number.POSITIVE_INFINITY;
      for (const j of bucketIndices) {
        if (j === i || consumedMultiHop.has(j)) {
          continue;
        }
        const cand = working[j];
        const candMeta = metaList[j];
        if (
          cand.skipAutoReconcile ||
          cand.type === "transfer" ||
          !candMeta.isMfTransfer ||
          candMeta.signedAmount >= 0
        ) {
          continue;
        }
        if (candMeta.accountKey === targetKey || !candMeta.isPassthrough) {
          continue;
        }
        const diff = diffDaysFromMs(targetMeta.dateMs, candMeta.dateMs);
        if (diff <= 1 && diff < bestMidDiff) {
          bestMidDiff = diff;
          bestMidIdx = j;
        }
      }

      if (bestMidIdx === -1) {
        continue;
      }
      const midOut = working[bestMidIdx];
      const midMeta = metaList[bestMidIdx];
      const midKey = midMeta.accountKey;

      // 出金元の実口座（連動先が指定されていれば厳密一致、未指定なら別実口座）を探す
      let bestSrcIdx = -1;
      let bestSrcDiff = Number.POSITIVE_INFINITY;
      for (const k of bucketIndices) {
        if (k === i || k === bestMidIdx || consumedMultiHop.has(k)) {
          continue;
        }
        const cand = working[k];
        const candMeta = metaList[k];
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
          candMeta.accountKey === midKey
        ) {
          continue;
        }
        if (midMeta.linkedAccountId) {
          if (cand.accountId !== midMeta.linkedAccountId) {
            continue;
          }
        } else if (candMeta.isPassthrough) {
          continue;
        }
        const diff = diffDaysFromMs(midMeta.dateMs, candMeta.dateMs);
        if (diff <= 1 && diff < bestSrcDiff) {
          bestSrcDiff = diff;
          bestSrcIdx = k;
        }
      }

      if (bestSrcIdx === -1) {
        continue;
      }
      const srcOut = working[bestSrcIdx];
      consumedMultiHop.add(i);
      consumedMultiHop.add(bestMidIdx);
      consumedMultiHop.add(bestSrcIdx);
      transferChainsMergedCount += 1;

      const viaName = getTxAccountDisplayName(
        midOut,
        accountsById,
        rawEventsById,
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
      const mergedDesc = baseDesc.includes(viaNote)
        ? baseDesc
        : baseDesc
          ? `${baseDesc}（${viaNote}）`
          : viaNote;

      const earliestDate = [srcOut.date, midOut.date, targetIn.date].sort()[0];
      createdMultiHop.push({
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
        updatedAt: now,
      });
    }
  }

  if (consumedMultiHop.size > 0) {
    working = [
      ...working.filter((_, idx) => !consumedMultiHop.has(idx)),
      ...createdMultiHop,
    ];
  }
  return { transactions: working, mergedCount: transferChainsMergedCount };
}

/** Step 3: 明示的な `振替=1` 口座間振替ペアおよび `linkBehavior: "auto_transfer"` 連動ペア統合 */
export function runStep3ExplicitTransferPairs(
  input: Transaction[],
  ctx: ReconcileContext,
): StepCountResult {
  const {
    rawEventsById,
    dateWindowDays,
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
        metaA.signedAmount === 0
      ) {
        continue;
      }
      const signedA = metaA.signedAmount;
      const keyA = metaA.accountKey;

      let matchedIdx = -1;
      let bestDiff = Number.POSITIVE_INFINITY;

      for (let bPos = aPos + 1; bPos < bucketIndices.length; bPos++) {
        const j = bucketIndices[bPos];
        if (consumedPair.has(j)) {
          continue;
        }
        const txB = working[j];
        const metaB = metaList[j];
        if (txB.skipAutoReconcile || txB.type === "transfer") {
          continue;
        }
        // 符号が逆で絶対値が一致
        if (signedA + metaB.signedAmount !== 0) {
          continue;
        }
        const keyB = metaB.accountKey;
        if (keyA === keyB && keyA !== "unlinked") {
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

        if (!isExplicitMfPair && !isDeclaredAutoTransfer) {
          continue;
        }

        const diffDays = diffDaysFromMs(metaA.dateMs, metaB.dateMs);
        const maxDays = isDeclaredAutoTransfer ? dateWindowDays : 1;
        if (diffDays > maxDays) {
          continue;
        }
        if (diffDays < bestDiff) {
          bestDiff = diffDays;
          matchedIdx = j;
        }
      }

      if (matchedIdx !== -1) {
        consumedPair.add(i);
        consumedPair.add(matchedIdx);
        const txB = working[matchedIdx];
        const txOut = signedA < 0 ? txA : txB;
        const txIn = signedA > 0 ? txA : txB;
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
