/**
 * 非破壊名寄せエンジンの割引相殺段階（Step 4: 通過枠内の割引・ポイント3段階事前相殺＆実請求額アンカー統合）
 */

import type { Transaction } from "./types.ts";
import type { ReconcileContext } from "./reconcilerHelpers.ts";
import {
  AMAZON_ANCHOR_WINDOW_DAYS,
  diffDaysFromMs,
  getTxAccountDisplayName,
  isPassthroughDiscountTx,
  isPassthroughShippingTx,
  SUBSCRIPTION_DISCOUNT_RATES,
} from "./reconcilerHelpers.ts";
import {
  appendUniqueViaAccounts,
  buildTxStepMetaList,
  combineUniqueIds,
  filterViaAccountsForDisplay,
  findDiscountSubsetMatchingSum,
} from "./reconcilerMatching.ts";
import type { StepCountResult } from "./reconcilerStepsEarly.ts";

/** Step 4: 通過枠内の割引・ポイント明細の 3 段階事前相殺と実請求額アンカー統合 */
export function runStep4PassthroughDiscounts(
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
  const passthroughByAccountAndDate = new Map<
    string,
    {
      accountId: string | null;
      linkedAccountId: string | null;
      orderDateMs: number;
      items: number[];
      shippings: number[];
      discounts: number[];
    }
  >();
  const anchorWithdrawalIndices: number[] = [];

  for (let i = 0; i < working.length; i++) {
    const tx = working[i];
    const meta = metaList[i];
    if (tx.skipAutoReconcile) {
      continue;
    }
    if (meta.isPassthrough) {
      const groupKey = `${meta.accountKey}\0${tx.date}`;
      const bucket = passthroughByAccountAndDate.get(groupKey) ?? {
        accountId: tx.accountId,
        linkedAccountId: meta.linkedAccountId,
        orderDateMs: meta.dateMs,
        items: [],
        shippings: [],
        discounts: [],
      };
      if (isPassthroughDiscountTx(tx, meta, rawEventsById)) {
        bucket.discounts.push(i);
      } else if (isPassthroughShippingTx(tx, meta)) {
        bucket.shippings.push(i);
      } else if (tx.type === "expense" && !meta.isMfTransfer) {
        bucket.items.push(i);
      }
      passthroughByAccountAndDate.set(groupKey, bucket);
    } else if (
      tx.type !== "transfer" &&
      meta.signedAmount < 0 &&
      tx.amount > 0 &&
      (meta.isMfTransfer || meta.isRealAccount)
    ) {
      anchorWithdrawalIndices.push(i);
    }
  }

  const consumedDiscountStep = new Set<number>();
  const anchorMatchedItemIndices = new Set<number>();

  for (const bucket of passthroughByAccountAndDate.values()) {
    if (bucket.discounts.length === 0 || bucket.items.length === 0) {
      continue;
    }

    const originalAmountByIdx = new Map<number, number>();
    for (const itemIdx of bucket.items) {
      originalAmountByIdx.set(itemIdx, working[itemIdx].amount);
    }

    const unusedDiscounts = () =>
      bucket.discounts.filter((idx) => !consumedDiscountStep.has(idx));
    const unusedShippings = () =>
      bucket.shippings.filter((idx) => !consumedDiscountStep.has(idx));

    // Step 4-1: 近接日（前後 5 日以内）の連動先口座または残余引落（振替=1）をアンカーにした逆算一致
    const nearbyAnchors = anchorWithdrawalIndices
      .filter((idx) => {
        if (consumedDiscountStep.has(idx)) {
          return false;
        }
        const aMeta = metaList[idx];
        const aTx = working[idx];
        if (
          diffDaysFromMs(bucket.orderDateMs, aMeta.dateMs) >
          AMAZON_ANCHOR_WINDOW_DAYS
        ) {
          return false;
        }
        // 連動先が設定されている場合は連動先口座または振替=1 のみ許可
        if (bucket.linkedAccountId) {
          return aTx.accountId === bucket.linkedAccountId || aMeta.isMfTransfer;
        }
        return aMeta.isMfTransfer;
      })
      .sort((a, b) => {
        const aLinked =
          bucket.linkedAccountId &&
          working[a].accountId === bucket.linkedAccountId
            ? 0
            : 1;
        const bLinked =
          bucket.linkedAccountId &&
          working[b].accountId === bucket.linkedAccountId
            ? 0
            : 1;
        if (aLinked !== bLinked) {
          return aLinked - bLinked;
        }
        return (
          diffDaysFromMs(bucket.orderDateMs, metaList[a].dateMs) -
          diffDaysFromMs(bucket.orderDateMs, metaList[b].dateMs)
        );
      });

    for (const itemIdx of bucket.items) {
      if (consumedDiscountStep.has(itemIdx)) {
        continue;
      }
      const availDiscounts = unusedDiscounts();
      if (availDiscounts.length === 0) {
        break;
      }
      const item = working[itemIdx];
      const availShippings = unusedShippings();

      let matchedAnchorIdx = -1;
      let matchedDiscountIdxs: number[] | null = null;
      let matchedShippingIdx = -1;

      for (const anchorIdx of nearbyAnchors) {
        if (consumedDiscountStep.has(anchorIdx)) {
          continue;
        }
        const anchor = working[anchorIdx];
        // (a) 商品額 - 割引和 === 引き落とし額
        const neededDiscount = item.amount - anchor.amount;
        if (neededDiscount > 0) {
          const subset = findDiscountSubsetMatchingSum(
            availDiscounts,
            working,
            neededDiscount,
          );
          if (subset) {
            matchedAnchorIdx = anchorIdx;
            matchedDiscountIdxs = subset;
            matchedShippingIdx = -1;
            break;
          }
        }
        // (b) 商品額 + 配送料 - 割引和 === 引き落とし額
        for (const shipIdx of availShippings) {
          const ship = working[shipIdx];
          const neededWithShip = item.amount + ship.amount - anchor.amount;
          if (neededWithShip > 0) {
            const subset = findDiscountSubsetMatchingSum(
              availDiscounts,
              working,
              neededWithShip,
            );
            if (subset) {
              matchedAnchorIdx = anchorIdx;
              matchedDiscountIdxs = subset;
              matchedShippingIdx = shipIdx;
              break;
            }
          }
        }
        if (matchedAnchorIdx !== -1) {
          break;
        }
      }

      if (matchedAnchorIdx !== -1 && matchedDiscountIdxs) {
        const anchor = working[matchedAnchorIdx];
        const anchorMeta = metaList[matchedAnchorIdx];
        const discountTotal = matchedDiscountIdxs.reduce(
          (sum, dIdx) => sum + working[dIdx].amount,
          0,
        );
        const shipAmount =
          matchedShippingIdx !== -1 ? working[matchedShippingIdx].amount : 0;
        const originalTotal = item.amount + shipAmount;

        // アンカーと対になる別口座の同日・同額マイナス振替も回収
        const extraAnchors: number[] = [];
        const anchorAccKey = anchorMeta.accountKey;
        for (const otherIdx of nearbyAnchors) {
          if (
            otherIdx === matchedAnchorIdx ||
            consumedDiscountStep.has(otherIdx)
          ) {
            continue;
          }
          const other = working[otherIdx];
          const otherMeta = metaList[otherIdx];
          if (
            otherMeta.isMfTransfer &&
            other.amount === anchor.amount &&
            diffDaysFromMs(anchorMeta.dateMs, otherMeta.dateMs) <= 1 &&
            otherMeta.accountKey !== anchorAccKey
          ) {
            extraAnchors.push(otherIdx);
            break;
          }
        }

        const allAnchorIdxs = [matchedAnchorIdx, ...extraAnchors];
        const realAnchorIdx = allAnchorIdxs.find(
          (idx) => metaList[idx].isRealAccount,
        );
        const primaryAnchor =
          realAnchorIdx !== undefined ? working[realAnchorIdx] : anchor;
        const resolvedAccountId =
          primaryAnchor.accountId ?? anchor.accountId ?? item.accountId;

        const primaryAccountName =
          resolvedAccountId !== null && resolvedAccountId !== undefined
            ? (accountsById.get(resolvedAccountId)?.name ?? "")
            : "";
        const rawViaNames = [
          ...allAnchorIdxs.map((idx) =>
            getTxAccountDisplayName(working[idx], accountsById, rawEventsById),
          ),
          getTxAccountDisplayName(item, accountsById, rawEventsById),
        ];
        const viaNames = filterViaAccountsForDisplay(
          primaryAccountName,
          rawViaNames,
        );

        const mergedRawIds = combineUniqueIds(
          item.rawEventIds,
          ...(matchedShippingIdx !== -1
            ? [working[matchedShippingIdx].rawEventIds]
            : []),
          ...matchedDiscountIdxs.map((idx) => working[idx].rawEventIds),
          ...allAnchorIdxs.map((idx) => working[idx].rawEventIds),
        );

        working[itemIdx] = {
          ...item,
          amount: anchor.amount,
          accountId: resolvedAccountId,
          rawEventIds: mergedRawIds,
          reconciliationKind: "transfer_chain",
          reconciliationMeta: {
            ...item.reconciliationMeta,
            viaAccounts: appendUniqueViaAccounts(
              item.reconciliationMeta?.viaAccounts,
              viaNames,
            ),
            originalAmount: originalTotal,
            discountAmount: discountTotal,
            pattern: "amazon_discount",
          },
          updatedAt: now,
        };

        for (const dIdx of matchedDiscountIdxs) {
          consumedDiscountStep.add(dIdx);
        }
        if (matchedShippingIdx !== -1) {
          consumedDiscountStep.add(matchedShippingIdx);
        }
        for (const aIdx of allAnchorIdxs) {
          consumedDiscountStep.add(aIdx);
        }
        anchorMatchedItemIndices.add(itemIdx);
        transferChainsMergedCount += 1;
      }
    }

    // Step 4-2: 同日単一商品・定期購入等の定率一致（5% / 10% / 15%）
    const remainingDiscountsAfterStep1 = unusedDiscounts();
    const unanchoredItems = bucket.items.filter(
      (idx) => !anchorMatchedItemIndices.has(idx),
    );

    if (
      remainingDiscountsAfterStep1.length > 0 &&
      unanchoredItems.length === 1
    ) {
      const singleIdx = unanchoredItems[0];
      const singleItem = working[singleIdx];
      const origAmt =
        singleItem.reconciliationMeta?.originalAmount ?? singleItem.amount;
      const totalDisc = remainingDiscountsAfterStep1.reduce(
        (sum, dIdx) => sum + working[dIdx].amount,
        0,
      );
      const netAmount = Math.max(0, singleItem.amount - totalDisc);
      working[singleIdx] = {
        ...singleItem,
        amount: netAmount,
        rawEventIds: combineUniqueIds(
          singleItem.rawEventIds,
          ...remainingDiscountsAfterStep1.map(
            (dIdx) => working[dIdx].rawEventIds,
          ),
        ),
        reconciliationKind: "transfer_chain",
        reconciliationMeta: {
          ...singleItem.reconciliationMeta,
          originalAmount: origAmt,
          discountAmount:
            (singleItem.reconciliationMeta?.discountAmount ?? 0) + totalDisc,
          pattern: "amazon_discount",
        },
        updatedAt: now,
      };
      for (const dIdx of remainingDiscountsAfterStep1) {
        consumedDiscountStep.add(dIdx);
      }
      transferChainsMergedCount += 1;
    } else if (
      remainingDiscountsAfterStep1.length > 0 &&
      unanchoredItems.length > 1
    ) {
      const matchedSubscriptionItems = new Set<number>();
      for (const dIdx of remainingDiscountsAfterStep1) {
        if (consumedDiscountStep.has(dIdx)) {
          continue;
        }
        const disc = working[dIdx];
        let bestItemIdx = -1;
        let bestError = Number.POSITIVE_INFINITY;

        for (const itemIdx of unanchoredItems) {
          if (matchedSubscriptionItems.has(itemIdx)) {
            continue;
          }
          const baseAmt =
            originalAmountByIdx.get(itemIdx) ?? working[itemIdx].amount;
          for (const rate of SUBSCRIPTION_DISCOUNT_RATES) {
            const expected = baseAmt * rate;
            const diff = Math.abs(disc.amount - expected);
            if (diff <= 1 && diff < bestError) {
              bestError = diff;
              bestItemIdx = itemIdx;
            }
          }
        }

        if (bestItemIdx !== -1) {
          const target = working[bestItemIdx];
          const origAmt =
            target.reconciliationMeta?.originalAmount ?? target.amount;
          working[bestItemIdx] = {
            ...target,
            amount: Math.max(0, target.amount - disc.amount),
            rawEventIds: combineUniqueIds(target.rawEventIds, disc.rawEventIds),
            reconciliationKind: "transfer_chain",
            reconciliationMeta: {
              ...target.reconciliationMeta,
              originalAmount: origAmt,
              discountAmount:
                (target.reconciliationMeta?.discountAmount ?? 0) + disc.amount,
              pattern: "amazon_discount",
            },
            updatedAt: now,
          };
          consumedDiscountStep.add(dIdx);
          matchedSubscriptionItems.add(bestItemIdx);
          transferChainsMergedCount += 1;
        }
      }
    }

    // Step 4-3: 注文全体割引・端数ポイントの単純フォールバック（残額最大明細から順に差し引き）
    const remainingDiscountsAfterStep2 = unusedDiscounts();
    if (remainingDiscountsAfterStep2.length > 0) {
      const fallbackCandidates =
        unanchoredItems.length > 0 ? unanchoredItems : bucket.items;
      for (const dIdx of remainingDiscountsAfterStep2) {
        const disc = working[dIdx];
        let remainingToDeduct = disc.amount;
        let appliedOnce = false;

        while (remainingToDeduct > 0) {
          let maxIdx = -1;
          let maxAmount = 0;
          for (const itemIdx of fallbackCandidates) {
            if (working[itemIdx].amount > maxAmount) {
              maxAmount = working[itemIdx].amount;
              maxIdx = itemIdx;
            }
          }
          if (maxIdx === -1) {
            if (!appliedOnce && fallbackCandidates.length > 0) {
              const headIdx = fallbackCandidates[0];
              const target = working[headIdx];
              const origAmt =
                target.reconciliationMeta?.originalAmount ?? target.amount;
              working[headIdx] = {
                ...target,
                rawEventIds: combineUniqueIds(
                  target.rawEventIds,
                  disc.rawEventIds,
                ),
                reconciliationKind: "transfer_chain",
                reconciliationMeta: {
                  ...target.reconciliationMeta,
                  originalAmount: origAmt,
                  discountAmount:
                    (target.reconciliationMeta?.discountAmount ?? 0) +
                    remainingToDeduct,
                  pattern: "amazon_discount",
                },
                updatedAt: now,
              };
              appliedOnce = true;
            }
            break;
          }

          const deduct = Math.min(working[maxIdx].amount, remainingToDeduct);
          const target = working[maxIdx];
          const origAmt =
            target.reconciliationMeta?.originalAmount ?? target.amount;
          working[maxIdx] = {
            ...target,
            amount: target.amount - deduct,
            rawEventIds: combineUniqueIds(target.rawEventIds, disc.rawEventIds),
            reconciliationKind: "transfer_chain",
            reconciliationMeta: {
              ...target.reconciliationMeta,
              originalAmount: origAmt,
              discountAmount:
                (target.reconciliationMeta?.discountAmount ?? 0) + deduct,
              pattern: "amazon_discount",
            },
            updatedAt: now,
          };
          remainingToDeduct -= deduct;
          appliedOnce = true;
        }

        if (appliedOnce) {
          consumedDiscountStep.add(dIdx);
          transferChainsMergedCount += 1;
        }
      }
    }
  }

  if (consumedDiscountStep.size > 0) {
    working = working.filter((_, idx) => !consumedDiscountStep.has(idx));
  }
  return { transactions: working, mergedCount: transferChainsMergedCount };
}
