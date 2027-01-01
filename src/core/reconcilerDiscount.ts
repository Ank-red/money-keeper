/** 非破壊名寄せエンジンの通過枠割引・ポイント事前相殺および実請求額アンカー統合ステージ（Step 4） */

import {
  appendUniqueViaAccounts,
  buildTxStepMetaList,
  combineUniqueIds,
  filterViaAccountsForDisplay,
  findDiscountSubsetMatchingSum,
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
  isPassthroughDiscountTx,
  isPassthroughShippingTx,
  SUBSCRIPTION_DISCOUNT_RATES,
} from "./reconcilerModel.ts";
import type { Transaction } from "./types.ts";

interface PassthroughOrderBucket {
  accountId: string | null;
  linkedAccountId: string | null;
  orderDateMs: number;
  items: number[];
  shippings: number[];
  discounts: number[];
}

interface DiscountStageState {
  working: Transaction[];
  metaList: readonly TxStepMeta[];
  ctx: ReconcileContext;
  consumed: Set<number>;
}

function groupPassthroughBucketsAndAnchors(
  working: readonly Transaction[],
  metaList: readonly TxStepMeta[],
  rawEventsById: ReconcileContext["rawEventsById"],
): {
  buckets: Map<string, PassthroughOrderBucket>;
  anchorWithdrawalIndices: number[];
} {
  const buckets = new Map<string, PassthroughOrderBucket>();
  const anchorWithdrawalIndices: number[] = [];

  for (let i = 0; i < working.length; i++) {
    const tx = working[i]!;
    const meta = metaList[i]!;
    if (tx.skipAutoReconcile) continue;

    if (meta.isPassthrough) {
      const groupKey = `${meta.accountKey}\0${tx.date}`;
      const bucket = buckets.get(groupKey) ?? {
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
      buckets.set(groupKey, bucket);
    } else if (
      tx.type !== "transfer" &&
      meta.signedAmount < 0 &&
      tx.amount > 0 &&
      (meta.isMfTransfer || meta.isRealAccount)
    ) {
      anchorWithdrawalIndices.push(i);
    }
  }

  return { buckets, anchorWithdrawalIndices };
}

function selectNearbyAnchorIndices(
  state: DiscountStageState,
  bucket: PassthroughOrderBucket,
  anchorWithdrawalIndices: readonly number[],
): number[] {
  return anchorWithdrawalIndices
    .filter((idx) => {
      if (state.consumed.has(idx)) return false;
      const aMeta = state.metaList[idx]!;
      const aTx = state.working[idx]!;
      if (
        diffDaysFromMs(bucket.orderDateMs, aMeta.dateMs) >
        AMAZON_ANCHOR_WINDOW_DAYS
      ) {
        return false;
      }
      if (bucket.linkedAccountId) {
        return aTx.accountId === bucket.linkedAccountId || aMeta.isMfTransfer;
      }
      return aMeta.isMfTransfer;
    })
    .sort((a, b) => {
      const aLinked =
        bucket.linkedAccountId &&
        state.working[a]!.accountId === bucket.linkedAccountId
          ? 0
          : 1;
      const bLinked =
        bucket.linkedAccountId &&
        state.working[b]!.accountId === bucket.linkedAccountId
          ? 0
          : 1;
      if (aLinked !== bLinked) return aLinked - bLinked;
      return (
        diffDaysFromMs(bucket.orderDateMs, state.metaList[a]!.dateMs) -
        diffDaysFromMs(bucket.orderDateMs, state.metaList[b]!.dateMs)
      );
    });
}

interface AnchorDiscountMatch {
  anchorIdx: number;
  discountIdxs: number[];
  shippingIdx: number;
}

function findAnchorDiscountMatchForItem(
  state: DiscountStageState,
  itemAmount: number,
  candidates: {
    nearbyAnchors: readonly number[];
    availDiscounts: readonly number[];
    availShippings: readonly number[];
  },
): AnchorDiscountMatch | null {
  for (const anchorIdx of candidates.nearbyAnchors) {
    if (state.consumed.has(anchorIdx)) continue;
    const anchor = state.working[anchorIdx]!;

    const neededDiscount = itemAmount - anchor.amount;
    if (neededDiscount > 0) {
      const subset = findDiscountSubsetMatchingSum(
        candidates.availDiscounts,
        state.working,
        neededDiscount,
      );
      if (subset) {
        return { anchorIdx, discountIdxs: subset, shippingIdx: -1 };
      }
    }

    for (const shipIdx of candidates.availShippings) {
      const ship = state.working[shipIdx]!;
      const neededWithShip = itemAmount + ship.amount - anchor.amount;
      if (neededWithShip <= 0) continue;
      const subset = findDiscountSubsetMatchingSum(
        candidates.availDiscounts,
        state.working,
        neededWithShip,
      );
      if (subset) {
        return { anchorIdx, discountIdxs: subset, shippingIdx: shipIdx };
      }
    }
  }
  return null;
}

function applyAnchorDiscountMerge(
  state: DiscountStageState,
  itemIdx: number,
  match: AnchorDiscountMatch,
  nearbyAnchors: readonly number[],
): void {
  const { working, metaList, ctx, consumed } = state;
  const item = working[itemIdx]!;
  const anchor = working[match.anchorIdx]!;
  const anchorMeta = metaList[match.anchorIdx]!;
  const discountTotal = match.discountIdxs.reduce(
    (sum, dIdx) => sum + working[dIdx]!.amount,
    0,
  );
  const shipAmount =
    match.shippingIdx !== -1 ? working[match.shippingIdx]!.amount : 0;

  const extraAnchors: number[] = [];
  for (const otherIdx of nearbyAnchors) {
    if (otherIdx === match.anchorIdx || consumed.has(otherIdx)) continue;
    const other = working[otherIdx]!;
    const otherMeta = metaList[otherIdx]!;
    if (
      otherMeta.isMfTransfer &&
      other.amount === anchor.amount &&
      diffDaysFromMs(anchorMeta.dateMs, otherMeta.dateMs) <= 1 &&
      otherMeta.accountKey !== anchorMeta.accountKey
    ) {
      extraAnchors.push(otherIdx);
      break;
    }
  }

  const allAnchorIdxs = [match.anchorIdx, ...extraAnchors];
  const realAnchorIdx = allAnchorIdxs.find(
    (idx) => metaList[idx]!.isRealAccount,
  );
  const primaryAnchor =
    realAnchorIdx !== undefined ? working[realAnchorIdx]! : anchor;
  const resolvedAccountId =
    primaryAnchor.accountId ?? anchor.accountId ?? item.accountId;
  const primaryAccountName = resolvedAccountId
    ? (ctx.accountsById.get(resolvedAccountId)?.name ?? "")
    : "";

  const rawViaNames = [
    ...allAnchorIdxs.map((idx) =>
      getTxAccountDisplayName(
        working[idx]!,
        ctx.accountsById,
        ctx.rawEventsById,
      ),
    ),
    getTxAccountDisplayName(item, ctx.accountsById, ctx.rawEventsById),
  ];
  const viaNames = filterViaAccountsForDisplay(primaryAccountName, rawViaNames);

  working[itemIdx] = {
    ...item,
    amount: anchor.amount,
    accountId: resolvedAccountId,
    rawEventIds: combineUniqueIds(
      item.rawEventIds,
      ...(match.shippingIdx !== -1
        ? [working[match.shippingIdx]!.rawEventIds]
        : []),
      ...match.discountIdxs.map((idx) => working[idx]!.rawEventIds),
      ...allAnchorIdxs.map((idx) => working[idx]!.rawEventIds),
    ),
    reconciliationKind: "transfer_chain",
    reconciliationMeta: {
      ...item.reconciliationMeta,
      viaAccounts: appendUniqueViaAccounts(
        item.reconciliationMeta?.viaAccounts,
        viaNames,
      ),
      originalAmount: item.amount + shipAmount,
      discountAmount: discountTotal,
      pattern: "amazon_discount",
    },
    updatedAt: ctx.now,
  };

  for (const dIdx of match.discountIdxs) consumed.add(dIdx);
  if (match.shippingIdx !== -1) consumed.add(match.shippingIdx);
  for (const aIdx of allAnchorIdxs) consumed.add(aIdx);
}

function findSubscriptionRateTargetIndex(
  working: readonly Transaction[],
  unanchoredItems: readonly number[],
  matchedItems: ReadonlySet<number>,
  params: {
    discountAmount: number;
    originalAmountByIdx: ReadonlyMap<number, number>;
  },
): number {
  let bestItemIdx = -1;
  let bestError = Number.POSITIVE_INFINITY;

  for (const itemIdx of unanchoredItems) {
    if (matchedItems.has(itemIdx)) continue;
    const baseAmt =
      params.originalAmountByIdx.get(itemIdx) ?? working[itemIdx]!.amount;
    for (const rate of SUBSCRIPTION_DISCOUNT_RATES) {
      const diff = Math.abs(params.discountAmount - baseAmt * rate);
      if (diff <= 1 && diff < bestError) {
        bestError = diff;
        bestItemIdx = itemIdx;
      }
    }
  }
  return bestItemIdx;
}

function applyStep4SubscriptionRateMatches(
  state: DiscountStageState,
  remainingDiscounts: readonly number[],
  unanchoredItems: readonly number[],
  originalAmountByIdx: ReadonlyMap<number, number>,
): number {
  if (remainingDiscounts.length === 0 || unanchoredItems.length === 0) {
    return 0;
  }

  const { working, ctx, consumed } = state;
  if (unanchoredItems.length === 1) {
    const singleIdx = unanchoredItems[0]!;
    const singleItem = working[singleIdx]!;
    const origAmt =
      singleItem.reconciliationMeta?.originalAmount ?? singleItem.amount;
    const totalDisc = remainingDiscounts.reduce(
      (sum, dIdx) => sum + working[dIdx]!.amount,
      0,
    );
    working[singleIdx] = {
      ...singleItem,
      amount: Math.max(0, singleItem.amount - totalDisc),
      rawEventIds: combineUniqueIds(
        singleItem.rawEventIds,
        ...remainingDiscounts.map((dIdx) => working[dIdx]!.rawEventIds),
      ),
      reconciliationKind: "transfer_chain",
      reconciliationMeta: {
        ...singleItem.reconciliationMeta,
        originalAmount: origAmt,
        discountAmount:
          (singleItem.reconciliationMeta?.discountAmount ?? 0) + totalDisc,
        pattern: "amazon_discount",
      },
      updatedAt: ctx.now,
    };
    for (const dIdx of remainingDiscounts) consumed.add(dIdx);
    return 1;
  }

  let mergedCount = 0;
  const matchedSubscriptionItems = new Set<number>();
  for (const dIdx of remainingDiscounts) {
    if (consumed.has(dIdx)) continue;
    const disc = working[dIdx]!;
    const bestItemIdx = findSubscriptionRateTargetIndex(
      working,
      unanchoredItems,
      matchedSubscriptionItems,
      { discountAmount: disc.amount, originalAmountByIdx },
    );
    if (bestItemIdx === -1) continue;

    const target = working[bestItemIdx]!;
    const origAmt = target.reconciliationMeta?.originalAmount ?? target.amount;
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
      updatedAt: ctx.now,
    };
    consumed.add(dIdx);
    matchedSubscriptionItems.add(bestItemIdx);
    mergedCount += 1;
  }
  return mergedCount;
}

function deductSingleDiscountAcrossCandidates(
  state: DiscountStageState,
  disc: Transaction,
  fallbackCandidates: readonly number[],
): boolean {
  const { working, ctx } = state;
  let remainingToDeduct = disc.amount;
  let appliedOnce = false;

  while (remainingToDeduct > 0) {
    let maxIdx = -1;
    let maxAmount = 0;
    for (const itemIdx of fallbackCandidates) {
      if (working[itemIdx]!.amount > maxAmount) {
        maxAmount = working[itemIdx]!.amount;
        maxIdx = itemIdx;
      }
    }

    if (maxIdx === -1) {
      if (!appliedOnce && fallbackCandidates.length > 0) {
        const headIdx = fallbackCandidates[0]!;
        const target = working[headIdx]!;
        const origAmt =
          target.reconciliationMeta?.originalAmount ?? target.amount;
        working[headIdx] = {
          ...target,
          rawEventIds: combineUniqueIds(target.rawEventIds, disc.rawEventIds),
          reconciliationKind: "transfer_chain",
          reconciliationMeta: {
            ...target.reconciliationMeta,
            originalAmount: origAmt,
            discountAmount:
              (target.reconciliationMeta?.discountAmount ?? 0) +
              remainingToDeduct,
            pattern: "amazon_discount",
          },
          updatedAt: ctx.now,
        };
        appliedOnce = true;
      }
      break;
    }

    const deduct = Math.min(working[maxIdx]!.amount, remainingToDeduct);
    const target = working[maxIdx]!;
    const origAmt = target.reconciliationMeta?.originalAmount ?? target.amount;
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
      updatedAt: ctx.now,
    };
    remainingToDeduct -= deduct;
    appliedOnce = true;
  }
  return appliedOnce;
}

function processPassthroughOrderBucket(
  state: DiscountStageState,
  bucket: PassthroughOrderBucket,
  anchorWithdrawalIndices: readonly number[],
): number {
  let mergedCount = 0;
  const originalAmountByIdx = new Map<number, number>();
  for (const itemIdx of bucket.items) {
    originalAmountByIdx.set(itemIdx, state.working[itemIdx]!.amount);
  }

  const unusedDiscounts = () =>
    bucket.discounts.filter((idx) => !state.consumed.has(idx));
  const unusedShippings = () =>
    bucket.shippings.filter((idx) => !state.consumed.has(idx));

  const nearbyAnchors = selectNearbyAnchorIndices(
    state,
    bucket,
    anchorWithdrawalIndices,
  );
  const anchorMatchedItems = new Set<number>();

  for (const itemIdx of bucket.items) {
    if (state.consumed.has(itemIdx)) continue;
    const availDiscounts = unusedDiscounts();
    if (availDiscounts.length === 0) break;

    const match = findAnchorDiscountMatchForItem(
      state,
      state.working[itemIdx]!.amount,
      {
        nearbyAnchors,
        availDiscounts,
        availShippings: unusedShippings(),
      },
    );
    if (!match) continue;

    applyAnchorDiscountMerge(state, itemIdx, match, nearbyAnchors);
    anchorMatchedItems.add(itemIdx);
    mergedCount += 1;
  }

  const unanchoredItems = bucket.items.filter(
    (idx) => !anchorMatchedItems.has(idx),
  );
  mergedCount += applyStep4SubscriptionRateMatches(
    state,
    unusedDiscounts(),
    unanchoredItems,
    originalAmountByIdx,
  );

  const fallbackCandidates =
    unanchoredItems.length > 0 ? unanchoredItems : bucket.items;
  for (const dIdx of unusedDiscounts()) {
    if (
      deductSingleDiscountAcrossCandidates(
        state,
        state.working[dIdx]!,
        fallbackCandidates,
      )
    ) {
      state.consumed.add(dIdx);
      mergedCount += 1;
    }
  }
  return mergedCount;
}

/** Step 4: 通過枠内の割引・ポイント明細の 3 段階事前相殺と実請求額アンカー統合 */
export function runStep4PassthroughDiscounts(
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
  const { buckets, anchorWithdrawalIndices } =
    groupPassthroughBucketsAndAnchors(working, metaList, ctx.rawEventsById);
  const state: DiscountStageState = {
    working,
    metaList,
    ctx,
    consumed: new Set<number>(),
  };

  let mergedCount = 0;
  for (const bucket of buckets.values()) {
    if (bucket.discounts.length === 0 || bucket.items.length === 0) continue;
    mergedCount += processPassthroughOrderBucket(
      state,
      bucket,
      anchorWithdrawalIndices,
    );
  }

  const transactions =
    state.consumed.size > 0
      ? working.filter((_, idx) => !state.consumed.has(idx))
      : working;
  return { transactions, mergedCount };
}
