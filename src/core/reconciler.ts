/**
 * MoneyKeeper 非破壊名寄せ・振替チェーン統合エンジン
 *
 * 1. 同一決済の重複明細名寄せ（速報メール＋確定 CSV 等のマージ。同一ソース・別 externalId は統合しない）
 * 2. 通過枠・名目マージ口座（`showBalance: false` / `linkBehavior: "merge_detail"`）経由の 3 段チャージ統合
 * 3. 明示的 `振替=1` の口座間振替ペアおよび `linkBehavior: "auto_transfer"` 連動ペア統合（最優先で通常振替を保護）
 * 4. 通過枠（EC 履歴・決済通過枠）内の割引・ポイント明細の 3 段階事前相殺＆実請求額アンカー統合
 * 5. `linkBehavior: "merge_detail"` / 通過枠口座の決済引き落とし連鎖統合（名目・カテゴリを連動先口座へ引き継ぎ）
 * 6. キーワード推定による口座間振替ペアおよび多段振替チェーン統合
 * 7. 相手不在の単独 `振替=1` の片側振替化・`計算対象=0` の集計除外保持
 * 8. 手動解除（`splitTransaction`）および手動再統合（`mergeTransactions`）
 *
 * 元の生ログ（`RawEvent`）は一切削除・改変せず、`Transaction.rawEventIds` によって追跡性を保つ。
 */

import {
  type Account,
  type AccountCategory,
  type AccountLinkBehavior,
  type Category,
  DEFAULT_ACCOUNT_IDS,
  type RawEvent,
  type Transaction,
  type TransactionReconciliationMeta,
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
  /** 口座一覧（経由口座名表示や連動ルール判定に利用・任意） */
  accounts?: readonly Account[];
  /** 口座カテゴリ一覧（通過枠 `showBalance === false` 等の宣言的判定に利用・任意） */
  accountCategories?: readonly AccountCategory[];
  /** カテゴリ一覧（CSV の `categoryHint` からの完全一致照合に利用・任意） */
  categories?: readonly Category[];
  /** 振替キーワードの上書き・追加（任意） */
  transferKeywords?: readonly string[];
  /** 既定口座 ID（`RawEvent.accountId === undefined` 時のフォールバック） */
  defaultAccountId?: string | null;
  /** 更新タイムスタンプ（テスト決定性のため注入可能） */
  now?: string;
}

/** 名寄せ・統合処理の結果 */
export interface ReconcileResult {
  /** 統合後の取引一覧 */
  transactions: Transaction[];
  /** 統合された重複グループ数 */
  duplicatesMergedCount: number;
  /** 統合された振替ペア・デビット連鎖・割引相殺チェーン数 */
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
  /** 既に取り込み済み (`[source, externalId]` 一致) としてスキップされた `RawEvent` 件数 */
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
  defaultAccountId?: string | null;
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
const AMAZON_ANCHOR_WINDOW_DAYS = 5;
const SUBSCRIPTION_DISCOUNT_RATES: readonly number[] = [0.05, 0.1, 0.15];

/** `YYYY-MM-DD` 文字列を UTC ミリ秒へ変換する（不正時は `NaN`） */
function parseIsoDateMs(date: string): number {
  if (!ISO_DATE_PATTERN.test(date)) {
    return Number.NaN;
  }
  return Date.parse(`${date}T00:00:00Z`);
}

/** 事前計算済み UTC ミリ秒間の日数差（絶対値）を算出する */
function diffDaysFromMs(timeA: number, timeB: number): number {
  if (!Number.isFinite(timeA) || !Number.isFinite(timeB)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.abs(timeA - timeB) / MS_PER_DAY;
}

/** `YYYY-MM-DD` 文字列間の日数差（絶対値）を算出する */
export function calculateDateDiffDays(dateA: string, dateB: string): number {
  return diffDaysFromMs(parseIsoDateMs(dateA), parseIsoDateMs(dateB));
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

/** `[source, externalId]` の複合重複排除キーを生成する */
export function buildSourceExternalIdKey(
  source: string,
  externalId: string | null | undefined,
): string | null {
  if (typeof externalId !== "string" || externalId.length === 0) {
    return null;
  }
  return `${source}\0${externalId}`;
}

/** 有効取引が参照している既取り込み済みキー集合 */
export interface ActiveImportedRawEventKeys {
  referencedRawEventIds: Set<string>;
  activeSourceExtKeys: Set<string>;
}

/**
 * 既存取引が参照している `RawEvent.id` および `[source, externalId]` キー集合を O(N) で構築する
 */
export function collectActiveImportedRawEventKeys(
  existingTransactions: readonly Transaction[],
  existingRawEvents: readonly RawEvent[],
): ActiveImportedRawEventKeys {
  const referencedRawEventIds = new Set<string>();
  for (const tx of existingTransactions) {
    for (const rawId of tx.rawEventIds) {
      referencedRawEventIds.add(rawId);
    }
  }

  const existingRawEventsById = new Map<string, RawEvent>();
  for (const raw of existingRawEvents) {
    existingRawEventsById.set(raw.id, raw);
  }

  const activeSourceExtKeys = new Set<string>();
  for (const rawId of referencedRawEventIds) {
    const raw = existingRawEventsById.get(rawId);
    const key = raw
      ? buildSourceExternalIdKey(raw.source, raw.externalId)
      : null;
    if (key) {
      activeSourceExtKeys.add(key);
    }
  }

  return { referencedRawEventIds, activeSourceExtKeys };
}

/**
 * 対象の `RawEvent` が既存台帳に取り込み済みかどうかを O(1) で判定する
 */
export function isRawEventAlreadyImported(
  raw: Pick<RawEvent, "id" | "source" | "externalId">,
  keys: ActiveImportedRawEventKeys,
): boolean {
  if (keys.referencedRawEventIds.has(raw.id)) {
    return true;
  }
  const sourceExtKey = buildSourceExternalIdKey(raw.source, raw.externalId);
  return sourceExtKey !== null && keys.activeSourceExtKeys.has(sourceExtKey);
}

function getMerchantLabel(
  tx: Pick<Transaction, "payee" | "description">,
): string {
  const payee = tx.payee.trim();
  const desc = tx.description.trim();
  if (payee && desc && payee !== desc) {
    return `${payee} ${desc}`;
  }
  return payee || desc;
}

function sanitizeDescriptionAgainstPayee(
  payee: string,
  description: string,
): string {
  const p = payee.trim();
  const d = description.trim();
  if (!d || d === p) {
    return "";
  }
  return d;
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

  const extKeysA = new Set<string>();
  for (const idA of a.rawEventIds) {
    const rawA = rawEventsById.get(idA);
    const key = rawA
      ? buildSourceExternalIdKey(rawA.source, rawA.externalId)
      : null;
    if (key) {
      extKeysA.add(key);
    }
  }
  if (extKeysA.size > 0) {
    for (const idB of b.rawEventIds) {
      const rawB = rawEventsById.get(idB);
      const key = rawB
        ? buildSourceExternalIdKey(rawB.source, rawB.externalId)
        : null;
      if (key && extKeysA.has(key)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 双方の取引が同一 `source` かつ互いに異なる非空 `externalId` を持つ場合 `true` を返す
 *
 * 同一の確定ソース（例: MoneyForward CSV）内の別取引（往復バス運賃・連日コンビニ等）を
 * 重複と誤認してマージすることを防ぐ。
 */
function hasDistinctExternalIdsSameSource(
  a: Transaction,
  b: Transaction,
  rawEventsById: ReadonlyMap<string, RawEvent>,
): boolean {
  const extIdsBySourceA = new Map<string, Set<string>>();
  for (const idA of a.rawEventIds) {
    const rawA = rawEventsById.get(idA);
    if (
      rawA &&
      typeof rawA.externalId === "string" &&
      rawA.externalId.length > 0
    ) {
      let set = extIdsBySourceA.get(rawA.source);
      if (!set) {
        set = new Set<string>();
        extIdsBySourceA.set(rawA.source, set);
      }
      set.add(rawA.externalId);
    }
  }
  if (extIdsBySourceA.size === 0) {
    return false;
  }
  for (const idB of b.rawEventIds) {
    const rawB = rawEventsById.get(idB);
    if (
      rawB &&
      typeof rawB.externalId === "string" &&
      rawB.externalId.length > 0
    ) {
      const idsA = extIdsBySourceA.get(rawB.source);
      if (idsA && idsA.size > 0 && !idsA.has(rawB.externalId)) {
        return true;
      }
    }
  }
  return false;
}

function getRawEventsForTx(
  tx: Transaction,
  rawEventsById: ReadonlyMap<string, RawEvent>,
): RawEvent[] {
  const list: RawEvent[] = [];
  for (const id of tx.rawEventIds) {
    const ev = rawEventsById.get(id);
    if (ev) {
      list.push(ev);
    }
  }
  return list;
}

function isRawEventMfTransfer(ev: RawEvent): boolean {
  return ev.payload?.isTransfer === true || ev.payload?.isTransferHint === true;
}

function isMfTransferTx(
  tx: Transaction,
  rawEventsById: ReadonlyMap<string, RawEvent>,
): boolean {
  const raws = getRawEventsForTx(tx, rawEventsById);
  if (raws.length === 0) {
    return false;
  }
  return raws.every((ev) => isRawEventMfTransfer(ev));
}

function getTxSignedAmount(
  tx: Transaction,
  rawEventsById: ReadonlyMap<string, RawEvent>,
): number {
  const raws = getRawEventsForTx(tx, rawEventsById);
  if (raws.length === 1) {
    return raws[0].amount;
  }
  if (tx.type === "income") {
    return Math.abs(tx.amount);
  }
  if (tx.type === "expense") {
    return -Math.abs(tx.amount);
  }
  return raws.length > 0 ? raws[0].amount : -Math.abs(tx.amount);
}

function getTxAccountDisplayName(
  tx: Transaction,
  accountsById: ReadonlyMap<string, Account>,
  rawEventsById: ReadonlyMap<string, RawEvent>,
): string {
  if (tx.accountId) {
    const acc = accountsById.get(tx.accountId);
    if (acc) {
      return acc.name;
    }
  }
  const raws = getRawEventsForTx(tx, rawEventsById);
  for (const ev of raws) {
    const hint = ev.payload?.accountNameHint;
    if (typeof hint === "string" && hint.trim().length > 0) {
      return hint.trim();
    }
  }
  return tx.accountId ?? "口座なし";
}

function getTxAccountIdentityKey(
  tx: Transaction,
  rawEventsById: ReadonlyMap<string, RawEvent>,
): string {
  if (tx.accountId) {
    return `id:${tx.accountId}`;
  }
  const raws = getRawEventsForTx(tx, rawEventsById);
  for (const ev of raws) {
    const hint = ev.payload?.accountNameHint;
    if (typeof hint === "string" && hint.trim().length > 0) {
      return `hint:${hint.normalize("NFKC").trim().toLowerCase()}`;
    }
  }
  return "unlinked";
}

/** 口座のカテゴリ設定・連動ルールから通過枠（残高非表示または名目マージ口座）かどうかを判定する */
function isPassthroughAccount(
  account: Account | undefined,
  accountCategoriesById: ReadonlyMap<string, AccountCategory>,
): boolean {
  if (!account) {
    return false;
  }
  if (account.linkBehavior === "merge_detail") {
    return true;
  }
  const cat = accountCategoriesById.get(account.categoryId);
  return cat ? !cat.showBalance : false;
}

/** 通過枠口座内の割引・ポイント・クーポン相殺明細かどうかを判定する */
function isPassthroughDiscountTx(
  tx: Transaction,
  meta: TxStepMeta,
  rawEventsById: ReadonlyMap<string, RawEvent>,
): boolean {
  if (tx.type !== "income" || tx.amount <= 0) {
    return false;
  }
  if (!meta.isPassthrough) {
    return false;
  }
  const text = `${tx.payee} ${tx.description}`.normalize("NFKC").toLowerCase();
  if (/割引|セール|ポイント|ギフト券|クーポン|discount|point|gift/.test(text)) {
    return true;
  }
  const raws = getRawEventsForTx(tx, rawEventsById);
  for (const ev of raws) {
    const major =
      typeof ev.payload?.majorCategory === "string"
        ? ev.payload.majorCategory
        : "";
    const minor =
      typeof ev.payload?.rawMinorCategory === "string"
        ? ev.payload.rawMinorCategory
        : typeof ev.payload?.minorCategory === "string"
          ? ev.payload.minorCategory
          : "";
    if (/ポイント|割引/.test(minor) || major === "収入") {
      return true;
    }
  }
  return false;
}

/** 通過枠口座内の配送料明細かどうかを判定する */
function isPassthroughShippingTx(tx: Transaction, meta: TxStepMeta): boolean {
  if (tx.type !== "expense" || tx.amount <= 0) {
    return false;
  }
  if (meta.isMfTransfer || !meta.isPassthrough) {
    return false;
  }
  const text = `${tx.payee} ${tx.description}`.normalize("NFKC").toLowerCase();
  return /配送料|送料|配送手数料|代引き手数料|shipping/.test(text);
}

/** ループ高速化用の事前計算済み取引メタ情報（口座カテゴリ＆連動ルールベース） */
interface TxStepMeta {
  isMfTransfer: boolean;
  signedAmount: number;
  absAmount: number;
  accountKey: string;
  dateMs: number;
  /** 口座カテゴリの `showBalance === false` または `linkBehavior === "merge_detail"` */
  isPassthrough: boolean;
  /** 実残高を持つ口座（`accountId !== null` かつ `!isPassthrough`） */
  isRealAccount: boolean;
  /** 口座の宣言的連動挙動 */
  linkBehavior: AccountLinkBehavior;
  /** 口座の連動先口座 ID */
  linkedAccountId: string | null;
}

function buildTxStepMetaList(
  list: readonly Transaction[],
  rawEventsById: ReadonlyMap<string, RawEvent>,
  accountsById: ReadonlyMap<string, Account>,
  accountCategoriesById: ReadonlyMap<string, AccountCategory>,
): TxStepMeta[] {
  const result: TxStepMeta[] = new Array(list.length);
  for (let i = 0; i < list.length; i++) {
    const tx = list[i];
    const acc = tx.accountId ? accountsById.get(tx.accountId) : undefined;
    const isPassthrough = isPassthroughAccount(acc, accountCategoriesById);
    result[i] = {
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
  }
  return result;
}

/** 絶対金額ごとのインデックス配列を構築する（O(N) 索引化） */
function buildAmountBuckets(
  list: readonly Transaction[],
): Map<number, number[]> {
  const buckets = new Map<number, number[]>();
  for (let i = 0; i < list.length; i++) {
    const amt = Math.abs(list[i].amount);
    let bucket = buckets.get(amt);
    if (!bucket) {
      bucket = [];
      buckets.set(amt, bucket);
    }
    bucket.push(i);
  }
  return buckets;
}

function isDuplicatePair(
  a: Transaction,
  b: Transaction,
  rawEventsById: ReadonlyMap<string, RawEvent>,
  dateWindowDays: number,
  similarityThreshold: number,
  precomputed?: {
    dateMsA: number;
    dateMsB: number;
    isMfTransferA: boolean;
    isMfTransferB: boolean;
  },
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

  // いずれかの元 RawEvent が同一 ID または同一 [source, externalId] を持つ場合は日時差に関わらず重複とみなす
  if (sharesRawEventOrExternalId(a, b, rawEventsById)) {
    return true;
  }

  // 同一ソースで互いに異なる非空 externalId を持つ場合は別々の確定取引なので絶対に重複マージしない
  if (hasDistinctExternalIdsSameSource(a, b, rawEventsById)) {
    return false;
  }

  // 明示的な MF 振替=1 行同士は重複名寄せではなく振替・連鎖ステップで処理する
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

function appendUniqueViaAccounts(
  existing: readonly string[] | undefined,
  additions: readonly string[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of [...(existing ?? []), ...additions]) {
    const trimmed = name.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * 割引明細の候補配列から、合計が `targetSum` に一致する部分集合インデックスを返す
 *
 * 組み合わせ爆発を避けるため、要素数 12 以下はビットマスク探索、
 * 13 件超は単体・2 件和・全和のみ探索する。
 */
function findDiscountSubsetMatchingSum(
  discountIndices: readonly number[],
  amountsByIdx: readonly Transaction[],
  targetSum: number,
): number[] | null {
  if (targetSum <= 0 || discountIndices.length === 0) {
    return null;
  }

  // 単体一致を最優先
  for (const idx of discountIndices) {
    if (amountsByIdx[idx].amount === targetSum) {
      return [idx];
    }
  }

  const n = discountIndices.length;
  if (n <= 12) {
    let bestMask = 0;
    let bestBitCount = Number.POSITIVE_INFINITY;
    const totalMasks = 1 << n;
    for (let mask = 1; mask < totalMasks; mask++) {
      // 単体は既に探索済み
      if ((mask & (mask - 1)) === 0) {
        continue;
      }
      let sum = 0;
      let bits = 0;
      for (let b = 0; b < n; b++) {
        if ((mask & (1 << b)) !== 0) {
          sum += amountsByIdx[discountIndices[b]].amount;
          bits += 1;
          if (sum > targetSum) {
            break;
          }
        }
      }
      if (sum === targetSum && bits < bestBitCount) {
        bestBitCount = bits;
        bestMask = mask;
      }
    }
    if (bestMask !== 0) {
      const matched: number[] = [];
      for (let b = 0; b < n; b++) {
        if ((bestMask & (1 << b)) !== 0) {
          matched.push(discountIndices[b]);
        }
      }
      return matched;
    }
    return null;
  }

  // 13 件超の場合は 2 件和と全和のみ
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      if (
        amountsByIdx[discountIndices[a]].amount +
          amountsByIdx[discountIndices[b]].amount ===
        targetSum
      ) {
        return [discountIndices[a], discountIndices[b]];
      }
    }
  }
  const allSum = discountIndices.reduce(
    (acc, idx) => acc + amountsByIdx[idx].amount,
    0,
  );
  if (allSum === targetSum) {
    return [...discountIndices];
  }
  return null;
}

/**
 * カテゴリヒント文字列を既存カテゴリ一覧と完全一致（単一名または `親 / 子`）で照合して初期 `categoryId` を解決する
 *
 * 曖昧な部分一致推測は行わず、明示的なマッピングまたは完全一致のみを採用する。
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

  const byId = new Map<string, Category>(candidates.map((c) => [c.id, c]));

  // 1. 階層表記（`親 / 子` または `親 > 子`）の完全一致
  const sepMatch = normalizedHint.split(/\s*[/>＞／]\s*/).filter(Boolean);
  if (sepMatch.length === 2) {
    const [parentNorm, childNorm] = sepMatch;
    for (const cat of candidates) {
      if (!cat.parentId) {
        continue;
      }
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

  // 2. カテゴリ単体名の完全一致（親カテゴリ優先）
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

/**
 * タイムライン表示用の経由口座一覧から主口座名と重複する要素を除外して整形する
 */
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
    if (!name || name === "口座なし") {
      continue;
    }
    if (normalizedPrimary && name === normalizedPrimary) {
      continue;
    }
    if (seen.has(name)) {
      continue;
    }
    seen.add(name);
    result.push(name);
  }
  return result;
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
    defaultAccountId?: string | null;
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
    payload.toAccountId === null
      ? null
      : typeof payload.toAccountId === "string"
        ? payload.toAccountId
        : undefined;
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

  // `accountId === null` は明示的な「口座なし」枠なのでフォールバックしない
  const accountId: string | null =
    rawEvent.accountId !== undefined
      ? rawEvent.accountId
      : options.defaultAccountId !== undefined
        ? options.defaultAccountId
        : DEFAULT_ACCOUNT_IDS.cash;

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

  const majorCategory =
    typeof payload.majorCategory === "string"
      ? payload.majorCategory.trim()
      : "";
  const minorCategory =
    typeof payload.minorCategory === "string"
      ? payload.minorCategory.trim()
      : "";
  const subCategory =
    minorCategory &&
    minorCategory !== "未分類" &&
    minorCategory !== majorCategory
      ? minorCategory
      : undefined;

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

/**
 * 取引一覧に対し、Amazon 割引相殺・重複明細名寄せ・デビット連鎖統合・振替ペア/多段チェーン統合を実行する（非破壊・純粋関数）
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
  const accountCategoriesById = new Map<string, AccountCategory>(
    (options.accountCategories ?? []).map((c) => [c.id, c]),
  );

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

  // ===========================================================================
  // Step 1: 同一決済の重複明細名寄せ（金額バケット索引化・同一ソース別 externalId は統合禁止）
  // ===========================================================================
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

  // ===========================================================================
  // Step 2: パターン 3 — 通過枠（`isPassthrough`）経由の 3 段チャージチェーン
  // (`-X [連動先/実口座, 振替=1]` + `-X [通過枠, 振替=1]` + `+X [受取口座, 振替=1]`)
  // ===========================================================================
  {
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

        const earliestDate = [
          srcOut.date,
          midOut.date,
          targetIn.date,
        ].sort()[0];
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
  }

  // ===========================================================================
  // Step 3: パターン 1-a — 明示的な `振替=1` の口座間振替ペア、および
  // `linkBehavior === "auto_transfer"` の連動先口座間ペア統合（最優先で保護）
  // ===========================================================================
  {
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
  }

  // ===========================================================================
  // Step 4: 通過枠（`isPassthrough`）内の割引・ポイント明細の 3 段階事前相殺と実請求額アンカー統合
  // （Step 2・3 でペアにならなかった残余のマイナス `振替=1` または連動先出金をアンカー候補にする）
  // ===========================================================================
  {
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
            return (
              aTx.accountId === bucket.linkedAccountId || aMeta.isMfTransfer
            );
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
              getTxAccountDisplayName(
                working[idx],
                accountsById,
                rawEventsById,
              ),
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
                  disc.amount,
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
              rawEventIds: combineUniqueIds(
                target.rawEventIds,
                disc.rawEventIds,
              ),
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
  }

  // ===========================================================================
  // Step 5: パターン 2 — `linkBehavior: "merge_detail"` / 通過枠口座の決済引き落とし連鎖
  // （名目・カテゴリを通過枠から連動先の実口座へ引き継ぎ、重複計上を解消）
  // ===========================================================================
  {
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
          const priority = isExactLinkedTarget
            ? 3
            : wMeta.isRealAccount
              ? 2
              : 1;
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
  }

  // ===========================================================================
  // Step 6: パターン 1-b — 残余に対する従来のキーワード推定による振替ペア統合
  // ===========================================================================
  {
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
  }

  // ===========================================================================
  // Step 7: 多段振替チェーン（A -> B と B -> C を A -> C へ非破壊統合・金額バケット索引化）
  // ===========================================================================
  {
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
              accountsById.get(current.toAccountId)?.name ??
              current.toAccountId;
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
  }

  // ===========================================================================
  // Step 8: パターン 4 — 相手不在の単独 `振替=1` 明細を片側振替へ変換（収支集計対象外）
  // ===========================================================================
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
