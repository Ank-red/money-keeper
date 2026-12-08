/**
 * MoneyKeeper 非破壊名寄せ・振替チェーン統合エンジン
 *
 * 1. 口座間振替ペア（出金＋入金）および多段振替チェーン（例: 銀行 → デビット → ICカード）の非破壊統合
 * 2. 同一決済の重複明細名寄せ（速報メール＋確定 CSV 等のマージ）
 * 3. 手動解除（`splitTransaction`）および手動再統合（`mergeTransactions`）
 *
 * 元の生ログ（`RawEvent`）は一切削除・改変せず、`Transaction.rawEventIds` によって追跡性を保つ。
 */

import {
  type Account,
  type Category,
  DEFAULT_ACCOUNT_IDS,
  type RawEvent,
  type Transaction,
  type TransactionType,
} from "./types";

/** 振替・チャージ判定用キーワード一覧（正規化小文字） */
export const DEFAULT_TRANSFER_KEYWORDS: readonly string[] = [
  "振替",
  "口座振替",
  "チャージ",
  "オートチャージ",
  "入金",
  "出金",
  "引出",
  "引き出し",
  "引落",
  "引き落とし",
  "atm",
  "suica",
  "icoca",
  "pasmo",
  "pitapa",
  "nimoca",
  "kitaca",
  "manaca",
  "sugoca",
  "toica",
  "mobiry",
  "デビット",
  "debit",
  "transfer",
  "ペイジー",
];

/** 名寄せエンジンの動作オプション */
export interface ReconcileOptions {
  /** 重複・振替の許容日付差（日数・既定 `3`） */
  dateWindowDays?: number;
  /** 店舗・摘要の類似度閾値（0.0〜1.0・既定 `0.5`） */
  similarityThreshold?: number;
  /** 口座一覧（経由口座名表示や口座種別判定に利用・任意） */
  accounts?: readonly Account[];
  /** カテゴリ一覧（CSV の `categoryHint` からの自動カテゴリ照合に利用・任意） */
  categories?: readonly Category[];
  /** 振替キーワードの上書き・追加（任意） */
  transferKeywords?: readonly string[];
  /** 既定口座 ID（`RawEvent.accountId` 未設定時のフォールバック） */
  defaultAccountId?: string;
  /** 更新タイムスタンプ（テスト決定性のため注入可能） */
  now?: string;
}

/** 名寄せ・統合処理の結果 */
export interface ReconcileResult {
  /** 統合後の取引一覧 */
  transactions: Transaction[];
  /** 統合された重複グループ数 */
  duplicatesMergedCount: number;
  /** 統合された振替ペア・チェーン数 */
  transferChainsMergedCount: number;
}

/** インポートプレビュー結果 */
export interface ImportReconcilePreview {
  /** 既定変換後に新規作成される取引候補 */
  transactionsToCreate: Transaction[];
  /** 既存取引と統合・更新される取引 */
  transactionsToUpdate: Transaction[];
  /** 振替チェーン統合等により既存から置き換えられる取引 ID */
  transactionIdsToRemove: string[];
  /** 既に取り込み済み (`externalId` 一致) としてスキップされた `RawEvent` 件数 */
  skippedAlreadyImportedCount: number;
  /** 重複統合された件数 */
  duplicatesMergedCount: number;
  /** 振替・チェーン統合された件数 */
  transferChainsMergedCount: number;
  /** 新規追加対象となる `RawEvent` 一覧 */
  acceptedRawEvents: RawEvent[];
}

/** 手動解除（`splitTransaction`）のオプション */
export interface SplitTransactionOptions {
  defaultAccountId?: string;
  categories?: readonly Category[];
  now?: string;
}

/** 手動統合（`mergeTransactions`）のオプション */
export interface MergeTransactionsOptions {
  /** 統合後取引の基準とする取引 ID（未指定時は先頭取引） */
  primaryId?: string;
  /** 口座間振替として統合するか */
  asTransfer?: boolean;
  /** 金額を明示上書きする場合に指定 */
  amountOverride?: number;
  now?: string;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` 文字列間の日数差（絶対値）を算出する */
export function calculateDateDiffDays(dateA: string, dateB: string): number {
  if (!ISO_DATE_PATTERN.test(dateA) || !ISO_DATE_PATTERN.test(dateB)) {
    return Number.POSITIVE_INFINITY;
  }
  const timeA = Date.parse(`${dateA}T00:00:00Z`);
  const timeB = Date.parse(`${dateB}T00:00:00Z`);
  if (!Number.isFinite(timeA) || !Number.isFinite(timeB)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.abs(timeA - timeB) / MS_PER_DAY;
}

/** 店舗名・摘要テキストを比較用に正規化する */
export function normalizeMerchantText(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(
      /^(?:カード利用|ご利用|決済|お支払い|支払|visa|mastercard|jcb|id|quicpay|paypay)[*:：\s/-]*/i,
      "",
    )
    .replace(/[\s　・\-_.,/\\()（）「」『』[\]*＊:：]+/g, "");
}

/** 2-gram Sørensen–Dice 係数により文字列類似度（0.0〜1.0）を算出する */
export function calculateTextSimilarity(rawA: string, rawB: string): number {
  const a = normalizeMerchantText(rawA);
  const b = normalizeMerchantText(rawB);
  if (!a || !b) {
    return 0;
  }
  if (a === b) {
    return 1;
  }
  if (a.length >= 3 && b.includes(a)) {
    return Math.max(0.75, a.length / b.length);
  }
  if (b.length >= 3 && a.includes(b)) {
    return Math.max(0.75, b.length / a.length);
  }
  if (a.length < 2 || b.length < 2) {
    return a === b ? 1 : 0;
  }

  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const gram = a.slice(i, i + 2);
    bigramsA.set(gram, (bigramsA.get(gram) ?? 0) + 1);
  }

  let intersection = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const gram = b.slice(i, i + 2);
    const count = bigramsA.get(gram) ?? 0;
    if (count > 0) {
      intersection += 1;
      bigramsA.set(gram, count - 1);
    }
  }

  const totalBigrams = a.length - 1 + (b.length - 1);
  return totalBigrams > 0 ? (2 * intersection) / totalBigrams : 0;
}

function getMerchantLabel(
  tx: Pick<Transaction, "payee" | "description">,
): string {
  const payee = tx.payee.trim();
  const desc = tx.description.trim();
  if (payee && desc) {
    return `${payee} ${desc}`;
  }
  return payee || desc;
}

function sharesRawEventOrExternalId(
  a: Transaction,
  b: Transaction,
  rawEventsById: ReadonlyMap<string, RawEvent>,
): boolean {
  const rawIdSetA = new Set(a.rawEventIds);
  for (const idB of b.rawEventIds) {
    if (rawIdSetA.has(idB)) {
      return true;
    }
  }

  const extIdsA = new Set(
    a.rawEventIds
      .map((id) => rawEventsById.get(id)?.externalId)
      .filter((v): v is string => typeof v === "string" && v.length > 0),
  );
  if (extIdsA.size > 0) {
    for (const idB of b.rawEventIds) {
      const extB = rawEventsById.get(idB)?.externalId;
      if (extB && extIdsA.has(extB)) {
        return true;
      }
    }
  }
  return false;
}

function isDuplicatePair(
  a: Transaction,
  b: Transaction,
  rawEventsById: ReadonlyMap<string, RawEvent>,
  dateWindowDays: number,
  similarityThreshold: number,
): boolean {
  if (a.type === "transfer" || b.type === "transfer") {
    return false;
  }
  if (a.type !== b.type) {
    return false;
  }
  if (Math.abs(a.amount) !== Math.abs(b.amount)) {
    return false;
  }

  // いずれかの元 RawEvent が同一 ID または同一 externalId を持つ場合は日時差に関わらず重複とみなす
  if (sharesRawEventOrExternalId(a, b, rawEventsById)) {
    return true;
  }

  const dateDiff = calculateDateDiffDays(a.date, b.date);
  if (dateDiff > dateWindowDays) {
    return false;
  }

  // 口座がどちらも設定されていて異なる場合は同一決済の重複とはみなさない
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

function hasTransferHint(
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

  const outAccount = accountsById.get(txOut.accountId);
  const inAccount = accountsById.get(txIn.accountId);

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

function pickRicherString(primary: string, secondary: string): string {
  const p = primary.trim();
  const s = secondary.trim();
  if (!p) {
    return s;
  }
  if (!s) {
    return p;
  }
  return s.length > p.length ? s : p;
}

function combineUniqueIds(
  a: readonly string[],
  b: readonly string[],
): string[] {
  return Array.from(new Set([...a, ...b]));
}

/**
 * CSV インポーター等が抽出した `categoryHint` 文字列を既存カテゴリ一覧と照合して初期 `categoryId` を解決する
 */
export function resolveCategoryIdFromHint(
  categoryHint: string | undefined,
  txType: TransactionType,
  categories: readonly Category[] | undefined,
): string | undefined {
  if (txType === "transfer" || !categoryHint || !categories?.length) {
    return undefined;
  }
  const normalizedHint = categoryHint.normalize("NFKC").trim().toLowerCase();
  if (!normalizedHint) {
    return undefined;
  }

  const candidates = categories.filter(
    (cat) => !cat.archived && cat.kind === txType,
  );
  if (candidates.length === 0) {
    return undefined;
  }

  // 1. 完全一致
  for (const cat of candidates) {
    if (cat.name.normalize("NFKC").trim().toLowerCase() === normalizedHint) {
      return cat.id;
    }
  }

  // 2. 区切り語（「水道・光熱・通信」→「水道」「光熱」「通信」等）での部分語完全一致
  for (const cat of candidates) {
    const parts = cat.name
      .normalize("NFKC")
      .toLowerCase()
      .split(/[・/\s、,]+/)
      .filter((p) => p.length > 0);
    if (parts.includes(normalizedHint)) {
      return cat.id;
    }
  }

  // 3. 2 文字以上の部分包含一致
  if (normalizedHint.length >= 2) {
    for (const cat of candidates) {
      const normalizedName = cat.name.normalize("NFKC").trim().toLowerCase();
      if (
        normalizedName.includes(normalizedHint) ||
        normalizedHint.includes(normalizedName)
      ) {
        return cat.id;
      }
    }
  }

  return undefined;
}

/**
 * どの取引からも参照されていない孤立 `RawEvent` 一覧を抽出する
 */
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

/**
 * 単一の `RawEvent` を標準的な `Transaction` へ変換する
 */
export function rawEventToTransaction(
  rawEvent: RawEvent,
  options: {
    defaultAccountId?: string;
    categories?: readonly Category[];
    transactionId?: string;
    now?: string;
    skipAutoReconcile?: boolean;
  } = {},
): Transaction {
  const now = options.now ?? new Date().toISOString();
  const payload = rawEvent.payload ?? {};
  const payloadType = payload.type;
  const payloadToAccountId =
    typeof payload.toAccountId === "string" ? payload.toAccountId : undefined;
  const payloadCategoryId =
    typeof payload.categoryId === "string" ? payload.categoryId : undefined;
  const payloadCategoryHint =
    typeof payload.categoryHint === "string" ? payload.categoryHint : undefined;

  let type: TransactionType;
  if (
    payloadType === "transfer" ||
    payloadType === "income" ||
    payloadType === "expense"
  ) {
    type = payloadType;
  } else {
    type = rawEvent.amount >= 0 ? "income" : "expense";
  }

  const accountId =
    rawEvent.accountId ?? options.defaultAccountId ?? DEFAULT_ACCOUNT_IDS.cash;
  const resolvedCategoryId =
    type === "transfer"
      ? undefined
      : (payloadCategoryId ??
        resolveCategoryIdFromHint(
          payloadCategoryHint,
          type,
          options.categories,
        ));

  return {
    id: options.transactionId ?? crypto.randomUUID(),
    date: rawEvent.occurredDate,
    type,
    amount: Math.abs(rawEvent.amount),
    accountId,
    toAccountId: type === "transfer" ? payloadToAccountId : undefined,
    categoryId: resolvedCategoryId,
    payee: rawEvent.payee?.trim() ?? "",
    description: rawEvent.description.trim(),
    rawEventIds: [rawEvent.id],
    skipAutoReconcile: options.skipAutoReconcile,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * 取引一覧に対し、重複明細名寄せ＋振替ペア統合＋多段振替チェーン統合を実行する（非破壊・純粋関数）
 */
export function reconcileTransactions(
  inputTransactions: readonly Transaction[],
  rawEventsById: ReadonlyMap<string, RawEvent> = new Map(),
  options: ReconcileOptions = {},
): ReconcileResult {
  const dateWindowDays = options.dateWindowDays ?? 3;
  const similarityThreshold = options.similarityThreshold ?? 0.5;
  const keywords = options.transferKeywords ?? DEFAULT_TRANSFER_KEYWORDS;
  const now = options.now ?? new Date().toISOString();
  const accountsById = new Map<string, Account>(
    (options.accounts ?? []).map((a) => [a.id, a]),
  );

  let working = inputTransactions.map((tx) => ({
    ...tx,
    rawEventIds: [...tx.rawEventIds],
  }));
  let duplicatesMergedCount = 0;
  let transferChainsMergedCount = 0;

  // Step 1: 同一決済の重複明細名寄せ
  const afterDuplicates: Transaction[] = [];
  const consumedDup = new Set<number>();

  for (let i = 0; i < working.length; i++) {
    if (consumedDup.has(i)) {
      continue;
    }
    let current = working[i];

    for (let j = i + 1; j < working.length; j++) {
      if (consumedDup.has(j)) {
        continue;
      }
      const candidate = working[j];
      const exactRawDup = sharesRawEventOrExternalId(
        current,
        candidate,
        rawEventsById,
      );
      // 手動分割済み（skipAutoReconcile）取引同士の再自動結合は抑止しつつ、
      // 同一 RawEvent ID / externalId の二重計上だけは必ず統合防御する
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
        )
      ) {
        consumedDup.add(j);
        duplicatesMergedCount += 1;
        current = {
          ...current,
          date: current.date <= candidate.date ? current.date : candidate.date,
          categoryId: current.categoryId ?? candidate.categoryId,
          payee: pickRicherString(current.payee, candidate.payee),
          description: pickRicherString(
            current.description,
            candidate.description,
          ),
          rawEventIds: combineUniqueIds(
            current.rawEventIds,
            candidate.rawEventIds,
          ),
          reconciliationKind: current.skipAutoReconcile
            ? current.reconciliationKind
            : "duplicate",
          updatedAt: now,
        };
      }
    }
    afterDuplicates.push(current);
  }

  working = afterDuplicates;

  // Step 2: 出金（expense）＋入金（income）の振替ペア統合
  const afterTransferPairs: Transaction[] = [];
  const consumedPair = new Set<number>();

  for (let i = 0; i < working.length; i++) {
    if (consumedPair.has(i)) {
      continue;
    }
    const txA = working[i];
    if (txA.skipAutoReconcile || txA.type === "transfer") {
      afterTransferPairs.push(txA);
      continue;
    }

    let matchedIdx = -1;
    let bestScore = -1;

    for (let j = i + 1; j < working.length; j++) {
      if (consumedPair.has(j)) {
        continue;
      }
      const txB = working[j];
      if (txB.skipAutoReconcile || txB.type === "transfer") {
        continue;
      }
      if (txA.type === txB.type) {
        continue;
      }
      if (txA.accountId === txB.accountId) {
        continue;
      }
      if (Math.abs(txA.amount) !== Math.abs(txB.amount)) {
        continue;
      }

      const diffDays = calculateDateDiffDays(txA.date, txB.date);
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
      consumedPair.add(matchedIdx);
      const txB = working[matchedIdx];
      const txOut = txA.type === "expense" ? txA : txB;
      const txIn = txA.type === "income" ? txA : txB;
      transferChainsMergedCount += 1;

      afterTransferPairs.push({
        id: txOut.id,
        date: txOut.date <= txIn.date ? txOut.date : txIn.date,
        type: "transfer",
        amount: Math.abs(txOut.amount),
        accountId: txOut.accountId,
        toAccountId: txIn.accountId,
        categoryId: undefined,
        payee: pickRicherString(txOut.payee, txIn.payee) || "口座間振替",
        description: pickRicherString(txOut.description, txIn.description),
        rawEventIds: combineUniqueIds(txOut.rawEventIds, txIn.rawEventIds),
        reconciliationKind: "transfer_chain",
        createdAt: txOut.createdAt,
        updatedAt: now,
      });
    } else {
      afterTransferPairs.push(txA);
    }
  }

  working = afterTransferPairs;

  // Step 3: 多段振替チェーン（A -> B と B -> C を A -> C へ非破壊統合・逆順計上日対応）
  const slots: Array<Transaction | null> = [...working];
  let mergedInPass = true;
  let guard = 0;

  while (mergedInPass && guard < 32) {
    mergedInPass = false;
    guard += 1;

    // 振替候補を日付昇順で安定走査し、逆順配列・逆順計上日でも取りこぼしと重複を防ぐ
    const transferIndices: number[] = [];
    for (let idx = 0; idx < slots.length; idx++) {
      const tx = slots[idx];
      if (
        tx &&
        !tx.skipAutoReconcile &&
        tx.type === "transfer" &&
        tx.toAccountId
      ) {
        transferIndices.push(idx);
      }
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
        if (Math.abs(current.amount) !== Math.abs(nextHop.amount)) {
          continue;
        }
        if (
          current.toAccountId !== nextHop.accountId ||
          current.accountId === nextHop.toAccountId
        ) {
          continue;
        }

        const diffDays = calculateDateDiffDays(current.date, nextHop.date);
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
        const baseDesc = pickRicherString(
          current.description,
          nextHop.description,
        );
        const mergedDesc = baseDesc.includes(viaNote)
          ? baseDesc
          : baseDesc
            ? `${baseDesc}（${viaNote}）`
            : viaNote;

        slots[i] = {
          ...current,
          date: current.date <= nextHop.date ? current.date : nextHop.date,
          toAccountId: nextHop.toAccountId,
          payee: pickRicherString(current.payee, nextHop.payee),
          description: mergedDesc,
          rawEventIds: combineUniqueIds(
            current.rawEventIds,
            nextHop.rawEventIds,
          ),
          reconciliationKind: "transfer_chain",
          updatedAt: now,
        };
        slots[bestJ] = null;
        mergedInPass = true;
        transferChainsMergedCount += 1;
      }
    }
  }

  working = slots.filter((tx): tx is Transaction => tx !== null);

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
  // 現在有効な取引（splitTransaction 後を含む）が参照している RawEvent ID とその externalId のみを重複スキップ対象にする
  // これにより、取引が手動削除された後に残った孤立 RawEvent は永久スキップされず再取り込み救済できる
  const referencedRawEventIds = new Set<string>();
  for (const tx of existingTransactions) {
    for (const rawId of tx.rawEventIds) {
      referencedRawEventIds.add(rawId);
    }
  }

  const existingRawEventsById = new Map(
    existingRawEvents.map((r) => [r.id, r]),
  );
  const activeExternalIds = new Set<string>();
  for (const rawId of referencedRawEventIds) {
    const extId = existingRawEventsById.get(rawId)?.externalId;
    if (typeof extId === "string" && extId.length > 0) {
      activeExternalIds.add(extId);
    }
  }

  const acceptedRawEvents: RawEvent[] = [];
  const seenIncomingIds = new Set<string>();
  const seenIncomingExtIds = new Set<string>();
  let skippedAlreadyImportedCount = 0;

  for (const raw of incomingRawEvents) {
    if (referencedRawEventIds.has(raw.id) || seenIncomingIds.has(raw.id)) {
      skippedAlreadyImportedCount += 1;
      continue;
    }
    if (raw.externalId) {
      if (
        activeExternalIds.has(raw.externalId) ||
        seenIncomingExtIds.has(raw.externalId)
      ) {
        skippedAlreadyImportedCount += 1;
        continue;
      }
      seenIncomingExtIds.add(raw.externalId);
    }
    seenIncomingIds.add(raw.id);
    acceptedRawEvents.push(raw);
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
      prev.toAccountId !== tx.toAccountId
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
    payee: mergedPayee,
    description: mergedDescription,
    rawEventIds: mergedRawEventIds,
    reconciliationKind: "manual",
    skipAutoReconcile: false,
    createdAt: primary.createdAt,
    updatedAt: now,
  };
}
