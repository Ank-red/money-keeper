/**
 * 非破壊名寄せエンジンの共通型・判定ヘルパー・生ログ変換ユーティリティ
 */

import type {
  Account,
  AccountCategory,
  AccountLinkBehavior,
  Category,
  RawEvent,
  Transaction,
} from "./types.ts";

/** 名寄せ段階間で共有する実行コンテキスト */
export interface ReconcileContext {
  rawEventsById: ReadonlyMap<string, RawEvent>;
  dateWindowDays: number;
  similarityThreshold: number;
  keywords: readonly string[];
  now: string;
  accountsById: ReadonlyMap<string, Account>;
  accountCategoriesById: ReadonlyMap<string, AccountCategory>;
}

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
export const AMAZON_ANCHOR_WINDOW_DAYS = 5;
export const SUBSCRIPTION_DISCOUNT_RATES: readonly number[] = [0.05, 0.1, 0.15];

/** `YYYY-MM-DD` 文字列を UTC ミリ秒へ変換する（不正時は `NaN`） */
export function parseIsoDateMs(date: string): number {
  if (!ISO_DATE_PATTERN.test(date)) {
    return Number.NaN;
  }
  return Date.parse(`${date}T00:00:00Z`);
}

/** 事前計算済み UTC ミリ秒間の日数差（絶対値）を算出する */
export function diffDaysFromMs(timeA: number, timeB: number): number {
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

/** 取引の内容（payee）とメモ（description）から名寄せ比較用の店舗・摘要ラベルを組み立てる */
export function getMerchantLabel(
  tx: Pick<Transaction, "payee" | "description">,
): string {
  const payee = tx.payee.trim();
  const desc = tx.description.trim();
  if (payee && desc && payee !== desc) {
    return `${payee} ${desc}`;
  }
  return payee || desc;
}

/** メモが内容（payee）と同一文字列または空欄の場合に空文字列へ正規化し二重表記を防ぐ */
export function sanitizeDescriptionAgainstPayee(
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

/** 2 つの取引が同一の RawEvent ID または同一 `[source, externalId]` を共有しているか判定する */
export function sharesRawEventOrExternalId(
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
export function hasDistinctExternalIdsSameSource(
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

/** 生ログイベントに明示的な振替フラグまたは振替ヒントが付与されているか判定する */
export function isRawEventMfTransfer(ev: RawEvent): boolean {
  return ev.payload?.isTransfer === true || ev.payload?.isTransferHint === true;
}

/** 取引に紐づくすべての生ログが明示的振替（振替=1 等）であるか判定する */
export function isMfTransferTx(
  tx: Transaction,
  rawEventsById: ReadonlyMap<string, RawEvent>,
): boolean {
  const raws = getRawEventsForTx(tx, rawEventsById);
  if (raws.length === 0) {
    return false;
  }
  return raws.every((ev) => isRawEventMfTransfer(ev));
}

/** 取引またはその元生ログから入出金の符号付き金額を取得する */
export function getTxSignedAmount(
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

/** 取引に紐づく口座の表示名（未登録時は生ログの口座名ヒント）を解決する */
export function getTxAccountDisplayName(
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

/** 名寄せ時の同一口座判定用に口座 ID または正規化済み口座名ヒントから識別キーを生成する */
export function getTxAccountIdentityKey(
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
export function isPassthroughAccount(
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
export function isPassthroughDiscountTx(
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
export function isPassthroughShippingTx(
  tx: Transaction,
  meta: TxStepMeta,
): boolean {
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
export interface TxStepMeta {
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
