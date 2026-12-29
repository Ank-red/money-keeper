/** 非破壊名寄せエンジンの照合・バケット索引・カテゴリ解決・生ログ変換モジュール */

import type { TxStepMeta } from "./reconcilerModel.ts";
import {
  calculateDateDiffDays,
  calculateTextSimilarity,
  diffDaysFromMs,
  getMerchantLabel,
  getTxAccountIdentityKey,
  getTxSignedAmount,
  hasDistinctExternalIdsSameSource,
  isMfTransferTx,
  isPassthroughAccount,
  isRawEventMfTransfer,
  parseIsoDateMs,
  sanitizeDescriptionAgainstPayee,
  sharesRawEventOrExternalId,
} from "./reconcilerModel.ts";
import type {
  Account,
  AccountCategory,
  Category,
  RawEvent,
  RawEventPayload,
  Transaction,
  TransactionType,
} from "./types.ts";
import { DEFAULT_ACCOUNT_IDS } from "./types.ts";

/** 取引一覧から名寄せ各ステップの高速判定用メタ情報配列を一括構築する */
export function buildTxStepMetaList(
  list: readonly Transaction[],
  rawEventsById: ReadonlyMap<string, RawEvent>,
  accountsById: ReadonlyMap<string, Account>,
  accountCategoriesById: ReadonlyMap<string, AccountCategory>,
): TxStepMeta[] {
  return Array.from(list, (tx) => {
    const acc = tx.accountId ? accountsById.get(tx.accountId) : undefined;
    const isPassthrough = isPassthroughAccount(acc, accountCategoriesById);
    return {
      isMfTransfer: isMfTransferTx(tx, rawEventsById),
      signedAmount: getTxSignedAmount(tx, rawEventsById),
      absAmount: Math.abs(tx.amount),
      accountKey: getTxAccountIdentityKey(tx, rawEventsById),
      dateMs: parseIsoDateMs(tx.date),
      isPassthrough,
      isRealAccount: acc !== undefined && !isPassthrough,
      linkBehavior: acc?.linkBehavior ?? "none",
      linkedAccountId: acc?.linkedAccountId ?? null,
    };
  });
}

/** 絶対金額ごとのインデックス配列を構築する（O(N) 索引化） */
export function buildAmountBuckets(
  list: readonly Transaction[],
): Map<number, number[]> {
  const buckets = new Map<number, number[]>();
  for (let i = 0; i < list.length; i++) {
    const amt = Math.abs(list[i]!.amount);
    const bucket = buckets.get(amt) ?? [];
    bucket.push(i);
    buckets.set(amt, bucket);
  }
  return buckets;
}

/** 重複ペア照合の判定パラメータ */
export interface DuplicatePairCheckOptions {
  dateWindowDays: number;
  similarityThreshold: number;
  precomputed?: {
    dateMsA: number;
    dateMsB: number;
    isMfTransferA: boolean;
    isMfTransferB: boolean;
  };
}

/** 2 つの取引が同一決済の重複明細ペアであるかを金額・日付窓・店舗名類似度から判定する */
export function isDuplicatePair(
  a: Transaction,
  b: Transaction,
  rawEventsById: ReadonlyMap<string, RawEvent>,
  options: DuplicatePairCheckOptions,
): boolean {
  if (a.type === "transfer" || b.type === "transfer" || a.type !== b.type) {
    return false;
  }
  if (Math.abs(a.amount) !== Math.abs(b.amount)) {
    return false;
  }
  if (sharesRawEventOrExternalId(a, b, rawEventsById)) {
    return true;
  }
  if (hasDistinctExternalIdsSameSource(a, b, rawEventsById)) {
    return false;
  }

  const { precomputed, dateWindowDays, similarityThreshold } = options;
  const isMfA = precomputed
    ? precomputed.isMfTransferA
    : isMfTransferTx(a, rawEventsById);
  const isMfB = precomputed
    ? precomputed.isMfTransferB
    : isMfTransferTx(b, rawEventsById);
  if (isMfA || isMfB) {
    return false;
  }

  const dateDiff = precomputed
    ? diffDaysFromMs(precomputed.dateMsA, precomputed.dateMsB)
    : calculateDateDiffDays(a.date, b.date);
  if (dateDiff > dateWindowDays) {
    return false;
  }
  if (a.accountId && b.accountId && a.accountId !== b.accountId) {
    return false;
  }

  const labelA = getMerchantLabel(a);
  const labelB = getMerchantLabel(b);
  if (!labelA || !labelB) {
    return dateDiff === 0;
  }

  const similarityPrimary = calculateTextSimilarity(
    a.payee || a.description,
    b.payee || b.description,
  );
  const similarityFull = calculateTextSimilarity(labelA, labelB);
  return Math.max(similarityPrimary, similarityFull) >= similarityThreshold;
}

/** 出金・入金ペアの摘要や口座名に口座間振替・チャージを示唆するキーワードが含まれるか判定する */
export function hasTransferHint(
  txOut: Transaction,
  txIn: Transaction,
  accountsById: ReadonlyMap<string, Account>,
  keywords: readonly string[],
): boolean {
  const combined =
    `${txOut.payee} ${txOut.description} ${txIn.payee} ${txIn.description}`
      .normalize("NFKC")
      .toLowerCase();

  for (const keyword of keywords) {
    if (combined.includes(keyword.normalize("NFKC").toLowerCase())) {
      return true;
    }
  }

  const outAccount = txOut.accountId
    ? accountsById.get(txOut.accountId)
    : undefined;
  const inAccount = txIn.accountId
    ? accountsById.get(txIn.accountId)
    : undefined;

  if (
    outAccount &&
    combined.includes(outAccount.name.normalize("NFKC").toLowerCase())
  ) {
    return true;
  }
  if (
    inAccount &&
    combined.includes(inAccount.name.normalize("NFKC").toLowerCase())
  ) {
    return true;
  }
  return false;
}

/** 2 つの文字列のうち情報量の多い（トリム後に非空でより長い）文字列を選択する */
export function pickRicherString(primary: string, secondary: string): string {
  const p = primary.trim();
  const s = secondary.trim();
  if (!p) return s;
  if (!s) return p;
  return s.length > p.length ? s : p;
}

/** 複数の ID 配列を出現順を保ったまま重複排除して結合する */
export function combineUniqueIds(
  ...lists: ReadonlyArray<readonly string[]>
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const id of list) {
      if (!seen.has(id)) {
        seen.add(id);
        result.push(id);
      }
    }
  }
  return result;
}

/** 既存の経由口座名リストへ新しい口座名群を空白除去・重複排除しながら追記する */
export function appendUniqueViaAccounts(
  existing: readonly string[] | undefined,
  additions: readonly string[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of [...(existing ?? []), ...additions]) {
    const trimmed = name.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function sumBitmaskSubset(
  mask: number,
  discountIndices: readonly number[],
  amountsByIdx: readonly Transaction[],
  targetSum: number,
): { sum: number; bits: number } {
  let sum = 0;
  let bits = 0;
  for (let b = 0; b < discountIndices.length; b++) {
    if ((mask & (1 << b)) !== 0) {
      sum += amountsByIdx[discountIndices[b]!]!.amount;
      bits += 1;
      if (sum > targetSum) break;
    }
  }
  return { sum, bits };
}

function findBestBitmaskSubset(
  discountIndices: readonly number[],
  amountsByIdx: readonly Transaction[],
  targetSum: number,
): number[] | null {
  const n = discountIndices.length;
  let bestMask = 0;
  let bestBitCount = Number.POSITIVE_INFINITY;
  const totalMasks = 1 << n;

  for (let mask = 1; mask < totalMasks; mask++) {
    if ((mask & (mask - 1)) === 0) continue;
    const { sum, bits } = sumBitmaskSubset(
      mask,
      discountIndices,
      amountsByIdx,
      targetSum,
    );
    if (sum === targetSum && bits < bestBitCount) {
      bestBitCount = bits;
      bestMask = mask;
    }
  }

  if (bestMask === 0) return null;
  const matched: number[] = [];
  for (let b = 0; b < n; b++) {
    if ((bestMask & (1 << b)) !== 0) {
      matched.push(discountIndices[b]!);
    }
  }
  return matched;
}

/** 割引明細の候補配列から、合計が `targetSum` に一致する部分集合インデックスを返す */
export function findDiscountSubsetMatchingSum(
  discountIndices: readonly number[],
  amountsByIdx: readonly Transaction[],
  targetSum: number,
): number[] | null {
  if (targetSum <= 0 || discountIndices.length === 0) {
    return null;
  }

  for (const idx of discountIndices) {
    if (amountsByIdx[idx]!.amount === targetSum) {
      return [idx];
    }
  }

  const n = discountIndices.length;
  if (n <= 12) {
    return findBestBitmaskSubset(discountIndices, amountsByIdx, targetSum);
  }

  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const idxA = discountIndices[a]!;
      const idxB = discountIndices[b]!;
      if (
        amountsByIdx[idxA]!.amount + amountsByIdx[idxB]!.amount ===
        targetSum
      ) {
        return [idxA, idxB];
      }
    }
  }
  const allSum = discountIndices.reduce(
    (acc, idx) => acc + amountsByIdx[idx]!.amount,
    0,
  );
  return allSum === targetSum ? [...discountIndices] : null;
}

function resolveCategoryIdFromHint(
  categoryHint: string | undefined,
  txType: TransactionType,
  categories: readonly Category[] | undefined,
): string | undefined {
  if (txType === "transfer" || !categoryHint || !categories?.length) {
    return undefined;
  }
  const normalizedHint = categoryHint.normalize("NFKC").trim().toLowerCase();
  if (!normalizedHint) return undefined;

  const candidates = categories.filter(
    (cat) => !cat.archived && cat.kind === txType,
  );
  if (candidates.length === 0) return undefined;

  const byId = new Map<string, Category>(candidates.map((c) => [c.id, c]));
  const sepMatch = normalizedHint.split(/\s*[/>＞／]\s*/).filter(Boolean);
  if (sepMatch.length === 2) {
    const [parentNorm, childNorm] = sepMatch;
    for (const cat of candidates) {
      if (!cat.parentId) continue;
      const parent = byId.get(cat.parentId);
      if (
        parent &&
        parent.name.normalize("NFKC").trim().toLowerCase() === parentNorm &&
        cat.name.normalize("NFKC").trim().toLowerCase() === childNorm
      ) {
        return cat.id;
      }
    }
  }

  for (const cat of candidates) {
    if (
      !cat.parentId &&
      cat.name.normalize("NFKC").trim().toLowerCase() === normalizedHint
    ) {
      return cat.id;
    }
  }
  for (const cat of candidates) {
    if (cat.name.normalize("NFKC").trim().toLowerCase() === normalizedHint) {
      return cat.id;
    }
  }
  return undefined;
}

/** タイムライン表示用の経由口座一覧から主口座名と重複する要素を除外して整形する */
export function filterViaAccountsForDisplay(
  primaryAccountName: string,
  viaAccounts: readonly string[] | undefined,
): string[] {
  if (!viaAccounts || viaAccounts.length === 0) {
    return [];
  }
  const normalizedPrimary = primaryAccountName.trim();
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of viaAccounts) {
    const name = raw.trim();
    if (!name || name === "口座なし") continue;
    if (normalizedPrimary && name === normalizedPrimary) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    result.push(name);
  }
  return result;
}

/** どの取引からも参照されていない孤立 `RawEvent` 一覧を抽出する */
export function findOrphanRawEvents(
  rawEvents: readonly RawEvent[],
  transactions: readonly Transaction[],
): RawEvent[] {
  const referencedIds = new Set<string>();
  for (const tx of transactions) {
    for (const id of tx.rawEventIds) {
      referencedIds.add(id);
    }
  }
  return rawEvents.filter((ev) => !referencedIds.has(ev.id));
}

function parsePayloadToAccountId(value: unknown): string | null | undefined {
  if (value === null) {
    return null;
  }
  return typeof value === "string" ? value : undefined;
}

function resolveRawEventTransactionType(
  payloadType: unknown,
  amount: number,
): TransactionType {
  if (
    payloadType === "transfer" ||
    payloadType === "income" ||
    payloadType === "expense"
  ) {
    return payloadType;
  }
  return amount >= 0 ? "income" : "expense";
}

function resolveRawEventAccountId(
  rawAccountId: string | null | undefined,
  defaultAccountId: string | null | undefined,
): string | null {
  if (rawAccountId !== undefined) {
    return rawAccountId;
  }
  if (defaultAccountId !== undefined) {
    return defaultAccountId;
  }
  return DEFAULT_ACCOUNT_IDS.cash;
}

function resolveRawEventSubCategory(
  payload: RawEventPayload,
): string | undefined {
  const majorCategory =
    typeof payload.majorCategory === "string"
      ? payload.majorCategory.trim()
      : "";
  const minorCategory =
    typeof payload.minorCategory === "string"
      ? payload.minorCategory.trim()
      : "";
  return minorCategory &&
    minorCategory !== "未分類" &&
    minorCategory !== majorCategory
    ? minorCategory
    : undefined;
}

/** 単一の `RawEvent` を標準的な `Transaction` へ変換する */
export function rawEventToTransaction(
  rawEvent: RawEvent,
  options: {
    defaultAccountId?: string | null;
    categories?: readonly Category[];
    transactionId?: string;
    now?: string;
    skipAutoReconcile?: boolean;
  } = {},
): Transaction {
  const now = options.now ?? new Date().toISOString();
  const payload = rawEvent.payload ?? {};
  const payloadToAccountId = parsePayloadToAccountId(payload.toAccountId);
  const payloadMappedCategoryId =
    typeof payload.mappedCategoryId === "string"
      ? payload.mappedCategoryId
      : undefined;
  const payloadCategoryId =
    typeof payload.categoryId === "string" ? payload.categoryId : undefined;
  const payloadCategoryHint =
    typeof payload.categoryHint === "string" ? payload.categoryHint : undefined;
  const isTransferRaw = isRawEventMfTransfer(rawEvent);
  const isCalculationTarget = payload.isCalculationTarget !== false;

  const type = resolveRawEventTransactionType(payload.type, rawEvent.amount);
  const accountId = resolveRawEventAccountId(
    rawEvent.accountId,
    options.defaultAccountId,
  );

  const resolvedCategoryId =
    type === "transfer" || isTransferRaw
      ? undefined
      : (payloadMappedCategoryId ??
        payloadCategoryId ??
        resolveCategoryIdFromHint(
          payloadCategoryHint,
          type,
          options.categories,
        ));
  const subCategory = resolveRawEventSubCategory(payload);

  const payee = rawEvent.payee?.trim() ?? "";
  const description = sanitizeDescriptionAgainstPayee(
    payee,
    rawEvent.description,
  );
  const excludeFromSummary =
    !isCalculationTarget && !isTransferRaw ? true : undefined;

  return {
    id: options.transactionId ?? crypto.randomUUID(),
    date: rawEvent.occurredDate,
    type,
    amount: Math.abs(rawEvent.amount),
    accountId,
    toAccountId: type === "transfer" ? payloadToAccountId : undefined,
    categoryId: resolvedCategoryId,
    subCategory,
    payee,
    description,
    rawEventIds: [rawEvent.id],
    excludeFromSummary,
    skipAutoReconcile: options.skipAutoReconcile,
    createdAt: now,
    updatedAt: now,
  };
}
