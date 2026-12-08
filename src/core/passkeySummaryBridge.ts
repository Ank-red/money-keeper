/**
 * ANKRED Passkey & E2EE Summary Bridge（送信側）
 *
 * Web Crypto API のみ（外部暗号依存ゼロ）を用いて、MoneyKeeper の生取引・加盟店名・メモを
 * 一切含まない最小財務サマリー（数 KB）をゼロ知識 AES-256-GCM で暗号化し、
 * `ank.red` 共通パスキー（WebAuthn PRF + HKDF-SHA-256）および
 * リカバリパスフレーズ（PBKDF2-HMAC-SHA-256）の二重鍵ラップ封筒を生成・検証する。
 */

import {
  calculateAllAccountBalances,
  calculateAllBudgetProgresses,
  calculateMonthlySummary,
  calculateTotalAssets,
} from "./balance";
import { bytesToBase64 } from "./pinLock";
import {
  type Account,
  type Budget,
  type Category,
  type Transaction,
  UNCATEGORIZED_CATEGORY_ID,
} from "./types";

/** E2EE サマリー封筒のスキーマ識別子 */
export const ANKRED_E2EE_SUMMARY_SCHEMA = "ankred-e2ee-summary-v1" as const;

/** MoneyKeeper サマリーペイロードのスキーマ識別子 */
export const MONEY_KEEPER_SUMMARY_PAYLOAD_SCHEMA =
  "money-keeper-summary-payload-v1" as const;

/** ANKRED エコシステム共通パスキーの既定 RP ID */
export const ANKRED_PASSKEY_DEFAULT_RP_ID = "ank.red" as const;

/** ペイロード AES-GCM 暗号化時の追加認証データ（AAD） */
export const ANKRED_SUMMARY_PAYLOAD_AAD =
  "ankred-e2ee-summary-v1:money-keeper" as const;

/** WebAuthn PRF 出力から KEK を導出する際の HKDF info */
export const ANKRED_DEK_WRAP_HKDF_INFO = "ankred-dek-wrap-v1" as const;

/** WebAuthn PRF 経路の DEK ラップ用 AAD */
export const ANKRED_DEK_WRAP_PRF_AAD =
  "ankred-dek-wrap-v1:webauthn-prf" as const;

/** PBKDF2 経路の DEK ラップ用 AAD */
export const ANKRED_DEK_WRAP_PBKDF2_AAD =
  "ankred-dek-wrap-v1:pbkdf2-sha256" as const;

/** PBKDF2 ラップ反復回数の下限・上限・既定値 */
export const ANKRED_PBKDF2_MIN_ITERATIONS = 210_000;
export const ANKRED_PBKDF2_MAX_ITERATIONS = 600_000;
export const ANKRED_PBKDF2_DEFAULT_ITERATIONS = 210_000;

/** DEK / IV / Salt のバイト長定数 */
export const ANKRED_DEK_BYTES = 32;
export const ANKRED_GCM_IV_BYTES = 12;
export const ANKRED_PBKDF2_SALT_BYTES = 16;
export const ANKRED_PRF_SALT_BYTES = 32;

/** サマリーに含める予算・定期支出の上限件数 */
export const ANKRED_MAX_SUMMARY_BUDGETS = 12;
export const ANKRED_MAX_SUMMARY_RECURRING_ITEMS = 20;

/** 登録済みパスキーの公開メタ情報（秘密鍵非含有）を保持する localStorage キー */
export const ANKRED_PASSKEY_META_STORAGE_KEY = "mk:ankred-passkey-meta";

/** WebAuthn PRF 拡張による DEK ラップエントリ */
export interface AnkredKeyWrapWebAuthnPrfV1 {
  kind: "webauthn-prf";
  rpId: string;
  credentialId: string;
  prfSalt: string;
  wrapIv: string;
  wrappedDek: string;
}

/** リカバリパスフレーズ（PBKDF2-HMAC-SHA-256）による DEK ラップエントリ */
export interface AnkredKeyWrapPbkdf2V1 {
  kind: "pbkdf2-sha256";
  kdfSalt: string;
  iterations: number;
  wrapIv: string;
  wrappedDek: string;
}

/** 封筒に含まれる鍵ラップエントリユニオン型 */
export type AnkredKeyWrapV1 =
  AnkredKeyWrapWebAuthnPrfV1 | AnkredKeyWrapPbkdf2V1;

/** ゼロ知識 E2EE サマリー封筒（`.mk-summary.json`） */
export interface AnkredEncryptedSummaryEnvelopeV1 {
  schema: typeof ANKRED_E2EE_SUMMARY_SCHEMA;
  producer: "money-keeper";
  exportedAt: string;
  keyWraps: AnkredKeyWrapV1[];
  payloadIv: string;
  ciphertext: string;
}

/** サマリーペイロード内の主要予算残高項目 */
export interface MoneyKeeperSummaryBudgetV1 {
  id: string;
  label: string;
  limitYen: number;
  spentYen: number;
  remainingYen: number;
}

/** サマリーペイロード内の定期支出・固定費項目（生加盟店名・メモ非含有） */
export interface MoneyKeeperSummaryRecurringItemV1 {
  label: string;
  estimatedYen: number;
  nextDate?: string;
  cycle: "monthly" | "yearly";
}

/** MoneyKeeper 最小財務サマリーペイロード（v1） */
export interface MoneyKeeperSummaryPayloadV1 {
  schema: typeof MONEY_KEEPER_SUMMARY_PAYLOAD_SCHEMA;
  generatedAt: string;
  yearMonth: string;
  totalAssetsYen: number;
  activeAccountCount: number;
  monthlyIncomeYen: number;
  monthlyExpenseYen: number;
  monthlyNetYen: number;
  budgets: MoneyKeeperSummaryBudgetV1[];
  recurringItems: MoneyKeeperSummaryRecurringItemV1[];
}

/** サマリー構築の入力パラメータ */
export interface BuildMoneyKeeperSummaryInput {
  accounts: readonly Account[];
  transactions: readonly Transaction[];
  categories: readonly Category[];
  budgets: readonly Budget[];
  yearMonth: string;
  generatedAt?: string;
}

/** WebAuthn PRF 鍵ラップの入力パラメータ */
export interface WebAuthnPrfWrapInput {
  rpId: string;
  credentialId: string;
  prfSalt: Uint8Array;
  prfSecret: Uint8Array;
}

/** サマリー暗号化オプション */
export interface EncryptSummaryOptions {
  /** リカバリパスフレーズ（任意・`webAuthnPrf` と併用または単独指定可） */
  passphrase?: string;
  /** PBKDF2 反復回数（210,000〜600,000・既定 210,000） */
  pbkdf2Iterations?: number;
  /** WebAuthn PRF ラップ入力（任意） */
  webAuthnPrf?: WebAuthnPrfWrapInput;
  /** 出力タイムスタンプ（ISO 8601・テスト注入用） */
  exportedAt?: string;
}

/** ブラウザへ保持するパスキー公開メタ情報（秘密鍵は一切含まない） */
export interface AnkredPasskeyMeta {
  credentialId: string;
  rpId: string;
  prfSupported: boolean;
  registeredAt: string;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** WebAuthn PRF 拡張型（標準 lib.dom 未定義環境向け最小型定義） */
interface PrfExtensionInputs {
  prf?: {
    eval?: {
      first: BufferSource;
      second?: BufferSource;
    };
  };
}

interface PrfExtensionOutputs {
  prf?: {
    enabled?: boolean;
    results?: {
      first?: ArrayBuffer;
      second?: ArrayBuffer;
    };
  };
}

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Base64 または Base64URL 文字列を Uint8Array へ安全にデコードする */
export function decodeBase64Flexible(encoded: string): Uint8Array | null {
  if (typeof encoded !== "string" || encoded.trim().length === 0) {
    return null;
  }
  const normalized = encoded.trim().replace(/-/g, "+").replace(/_/g, "/");
  const paddingNeeded = (4 - (normalized.length % 4)) % 4;
  const padded = `${normalized}${"=".repeat(paddingNeeded)}`;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(padded)) {
    return null;
  }
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

/** PBKDF2 反復回数がブリッジ許容範囲（210,000〜600,000 の整数）かを判定する */
export function isValidSummaryPbkdf2Iterations(
  iterations: unknown,
): iterations is number {
  return (
    typeof iterations === "number" &&
    Number.isInteger(iterations) &&
    iterations >= ANKRED_PBKDF2_MIN_ITERATIONS &&
    iterations <= ANKRED_PBKDF2_MAX_ITERATIONS
  );
}

function getCryptoSubtle(): SubtleCrypto {
  if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.subtle) {
    throw new Error("Web Crypto API (SubtleCrypto) が利用できない環境です。");
  }
  return globalThis.crypto.subtle;
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  if (typeof globalThis.crypto === "undefined") {
    throw new Error(
      "Web Crypto API (getRandomValues) が利用できない環境です。",
    );
  }
  const buf = new ArrayBuffer(length);
  const view = new Uint8Array(buf);
  globalThis.crypto.getRandomValues(view);
  return view;
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(bytes.byteLength);
  const view = new Uint8Array(buf);
  view.set(bytes);
  return view;
}

function utf8Bytes(text: string): Uint8Array<ArrayBuffer> {
  return toArrayBufferView(TEXT_ENCODER.encode(text));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) {
      return false;
    }
  }
  return true;
}

/** 日付文字列 `YYYY-MM-DD` に指定月数を加算する（月末超過時は末日へ丸める） */
function addMonthsToIsoDate(
  isoDate: string,
  monthsToAdd: number,
): string | undefined {
  if (!ISO_DATE_PATTERN.test(isoDate)) {
    return undefined;
  }
  const [yStr, mStr, dStr] = isoDate.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day)
  ) {
    return undefined;
  }
  const totalMonths = year * 12 + (month - 1) + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const lastDayOfTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth, 0),
  ).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

/** 2 つの `YYYY-MM` 年月間の月差（b - a）を算出する */
function diffYearMonths(ymA: string, ymB: string): number {
  const [yA, mA] = ymA.split("-").map(Number);
  const [yB, mB] = ymB.split("-").map(Number);
  return (yB - yA) * 12 + (mB - mA);
}

/**
 * 過去支出から定期支出・固定費サマリー候補を抽出する
 *
 * 【プライバシー不変条件】
 * 加盟店名（`payee`）やメモ（`description`）を一切参照・出力せず、
 * カテゴリ名と金額・発生周期のみから最大 20 件の最小サマリーを構築する。
 */
function detectRecurringExpenseSummary(
  transactions: readonly Transaction[],
  categoryById: ReadonlyMap<string, Category>,
): MoneyKeeperSummaryRecurringItemV1[] {
  interface ExpensePoint {
    date: string;
    yearMonth: string;
    amount: number;
  }

  const byCategory = new Map<string, ExpensePoint[]>();
  for (const tx of transactions) {
    if (tx.type !== "expense") {
      continue;
    }
    const amount = Math.round(Math.abs(tx.amount));
    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !ISO_DATE_PATTERN.test(tx.date)
    ) {
      continue;
    }
    const catKey = tx.categoryId ?? UNCATEGORIZED_CATEGORY_ID;
    const list = byCategory.get(catKey) ?? [];
    list.push({ date: tx.date, yearMonth: tx.date.slice(0, 7), amount });
    byCategory.set(catKey, list);
  }

  const results: MoneyKeeperSummaryRecurringItemV1[] = [];

  for (const [catKey, points] of byCategory.entries()) {
    if (points.length < 2) {
      continue;
    }
    points.sort((a, b) => a.date.localeCompare(b.date));

    // 近傍額クラスタ（平均比 ±15% または ±500 円以内）へ分類
    const clusters: ExpensePoint[][] = [];
    for (const pt of points) {
      let placed = false;
      for (const cluster of clusters) {
        const avg =
          cluster.reduce((sum, item) => sum + item.amount, 0) / cluster.length;
        const tolerance = Math.max(500, avg * 0.15);
        if (Math.abs(pt.amount - avg) <= tolerance) {
          cluster.push(pt);
          placed = true;
          break;
        }
      }
      if (!placed) {
        clusters.push([pt]);
      }
    }

    const categoryLabel =
      catKey === UNCATEGORIZED_CATEGORY_ID
        ? "定期支出"
        : (categoryById.get(catKey)?.name ?? "定期支出");

    for (const cluster of clusters) {
      // 同一月の複数件を月単位で代表化
      const byMonth = new Map<string, ExpensePoint>();
      for (const pt of cluster) {
        byMonth.set(pt.yearMonth, pt);
      }
      const distinctMonths = Array.from(byMonth.keys()).sort();
      if (distinctMonths.length < 2) {
        continue;
      }

      const gaps: number[] = [];
      for (let i = 1; i < distinctMonths.length; i++) {
        gaps.push(diffYearMonths(distinctMonths[i - 1], distinctMonths[i]));
      }
      const avgGap = gaps.reduce((s, g) => s + g, 0) / gaps.length;
      const latestPoint = byMonth.get(
        distinctMonths[distinctMonths.length - 1],
      ) as ExpensePoint;
      const estimatedYen = Math.round(
        cluster.reduce((sum, item) => sum + item.amount, 0) / cluster.length,
      );

      if (avgGap >= 0.8 && avgGap <= 1.5 && gaps.some((g) => g === 1)) {
        results.push({
          label: categoryLabel,
          estimatedYen,
          nextDate: addMonthsToIsoDate(latestPoint.date, 1),
          cycle: "monthly",
        });
      } else if (avgGap >= 11 && avgGap <= 13) {
        results.push({
          label: categoryLabel,
          estimatedYen,
          nextDate: addMonthsToIsoDate(latestPoint.date, 12),
          cycle: "yearly",
        });
      }
    }
  }

  results.sort(
    (a, b) =>
      b.estimatedYen - a.estimatedYen || a.label.localeCompare(b.label, "ja"),
  );
  return results.slice(0, ANKRED_MAX_SUMMARY_RECURRING_ITEMS);
}

/**
 * 生取引ログ・個別加盟店名・メモを一切含めない最小財務サマリーペイロードを構築する
 */
export function buildMoneyKeeperSummaryPayload(
  input: BuildMoneyKeeperSummaryInput,
): MoneyKeeperSummaryPayloadV1 {
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const balances = calculateAllAccountBalances(
    input.accounts,
    input.transactions,
  );
  const totalAssetsYen = Math.round(calculateTotalAssets(balances, false));
  const activeAccountCount = input.accounts.filter((a) => !a.archived).length;
  const monthly = calculateMonthlySummary(input.transactions, input.yearMonth);

  const categoryById = new Map(input.categories.map((c) => [c.id, c]));
  const budgetProgresses = calculateAllBudgetProgresses(
    input.budgets,
    input.transactions,
    input.yearMonth,
  );

  const budgets: MoneyKeeperSummaryBudgetV1[] = budgetProgresses
    .map((progress) => ({
      id: progress.budgetId,
      label: progress.categoryId
        ? (categoryById.get(progress.categoryId)?.name ?? "カテゴリ予算")
        : "全体支出",
      limitYen: Math.round(progress.limitAmount),
      spentYen: Math.round(progress.spentAmount),
      remainingYen: Math.round(progress.remainingAmount),
    }))
    .sort((a, b) => b.limitYen - a.limitYen || a.id.localeCompare(b.id))
    .slice(0, ANKRED_MAX_SUMMARY_BUDGETS);

  const recurringItems = detectRecurringExpenseSummary(
    input.transactions,
    categoryById,
  );

  return {
    schema: MONEY_KEEPER_SUMMARY_PAYLOAD_SCHEMA,
    generatedAt,
    yearMonth: input.yearMonth,
    totalAssetsYen,
    activeAccountCount,
    monthlyIncomeYen: Math.round(monthly.incomeTotal),
    monthlyExpenseYen: Math.round(monthly.expenseTotal),
    monthlyNetYen: Math.round(monthly.netAmount),
    budgets,
    recurringItems,
  };
}

/** HKDF-SHA-256 により WebAuthn PRF 32B 出力から 256-bit AES-GCM KEK を導出する */
async function deriveKekFromPrfSecret(
  prfSecret: Uint8Array,
  prfSalt: Uint8Array,
  usages: readonly KeyUsage[],
): Promise<CryptoKey> {
  const subtle = getCryptoSubtle();
  const ikm = await subtle.importKey(
    "raw",
    toArrayBufferView(prfSecret),
    { name: "HKDF" },
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBufferView(prfSalt),
      info: utf8Bytes(ANKRED_DEK_WRAP_HKDF_INFO),
    },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    [...usages],
  );
}

/** PBKDF2-HMAC-SHA-256 によりリカバリパスフレーズから 256-bit AES-GCM KEK を導出する */
async function deriveKekFromPassphrase(
  passphrase: string,
  kdfSalt: Uint8Array,
  iterations: number,
  usages: readonly KeyUsage[],
): Promise<CryptoKey> {
  if (!isValidSummaryPbkdf2Iterations(iterations)) {
    throw new Error(
      `PBKDF2 反復回数が許容範囲（${ANKRED_PBKDF2_MIN_ITERATIONS.toLocaleString()}〜${ANKRED_PBKDF2_MAX_ITERATIONS.toLocaleString()}）外です。`,
    );
  }
  const subtle = getCryptoSubtle();
  const keyMaterial = await subtle.importKey(
    "raw",
    utf8Bytes(passphrase),
    { name: "PBKDF2" },
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: toArrayBufferView(kdfSalt),
      iterations,
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    [...usages],
  );
}

/**
 * 財務サマリーペイロードをランダム 256-bit DEK で AES-GCM 暗号化し、
 * WebAuthn PRF および/または PBKDF2 パスフレーズで鍵ラップした E2EE 封筒を生成する
 *
 * 呼び出しごとに必ず CSPRNG で新規 12 バイト IV を生成し、IV 再利用を完全に防止する。
 */
export async function encryptMoneyKeeperSummaryEnvelope(
  payload: MoneyKeeperSummaryPayloadV1,
  options: EncryptSummaryOptions,
): Promise<AnkredEncryptedSummaryEnvelopeV1> {
  const hasPassphrase =
    typeof options.passphrase === "string" && options.passphrase.length > 0;
  const hasPrf = options.webAuthnPrf !== undefined;

  if (!hasPassphrase && !hasPrf) {
    throw new Error(
      "暗号化には WebAuthn パスキー PRF またはリカバリパスフレーズの少なくとも一方が必要です。",
    );
  }

  const pbkdf2Iterations =
    options.pbkdf2Iterations ?? ANKRED_PBKDF2_DEFAULT_ITERATIONS;
  if (hasPassphrase && !isValidSummaryPbkdf2Iterations(pbkdf2Iterations)) {
    throw new Error(
      `PBKDF2 反復回数は ${ANKRED_PBKDF2_MIN_ITERATIONS.toLocaleString()}〜${ANKRED_PBKDF2_MAX_ITERATIONS.toLocaleString()} の整数である必要があります。`,
    );
  }

  const subtle = getCryptoSubtle();
  const rawDek = randomBytes(ANKRED_DEK_BYTES);

  try {
    const dekKey = await subtle.importKey(
      "raw",
      rawDek,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"],
    );

    // 毎回新規 12B IV でペイロードを AES-GCM 暗号化
    const payloadIv = randomBytes(ANKRED_GCM_IV_BYTES);
    const plaintext = utf8Bytes(JSON.stringify(payload));
    const cipherBuf = await subtle.encrypt(
      {
        name: "AES-GCM",
        iv: payloadIv,
        additionalData: utf8Bytes(ANKRED_SUMMARY_PAYLOAD_AAD),
        tagLength: 128,
      },
      dekKey,
      plaintext,
    );

    const keyWraps: AnkredKeyWrapV1[] = [];

    if (options.webAuthnPrf) {
      const { rpId, credentialId, prfSalt, prfSecret } = options.webAuthnPrf;
      if (!rpId.trim() || !credentialId.trim()) {
        throw new Error(
          "WebAuthn PRF ラップには rpId と credentialId が必要です。",
        );
      }
      if (prfSalt.byteLength < 16) {
        throw new Error("WebAuthn PRF salt は 16 バイト以上が必要です。");
      }
      if (prfSecret.byteLength !== 32) {
        throw new Error(
          "WebAuthn PRF シークレット出力は 32 バイトである必要があります。",
        );
      }

      const prfKek = await deriveKekFromPrfSecret(prfSecret, prfSalt, [
        "encrypt",
      ]);
      const wrapIv = randomBytes(ANKRED_GCM_IV_BYTES);
      const wrappedBuf = await subtle.encrypt(
        {
          name: "AES-GCM",
          iv: wrapIv,
          additionalData: utf8Bytes(ANKRED_DEK_WRAP_PRF_AAD),
          tagLength: 128,
        },
        prfKek,
        rawDek,
      );

      keyWraps.push({
        kind: "webauthn-prf",
        rpId: rpId.trim(),
        credentialId: credentialId.trim(),
        prfSalt: bytesToBase64(prfSalt),
        wrapIv: bytesToBase64(wrapIv),
        wrappedDek: bytesToBase64(new Uint8Array(wrappedBuf)),
      });
    }

    if (hasPassphrase && options.passphrase) {
      const kdfSalt = randomBytes(ANKRED_PBKDF2_SALT_BYTES);
      const pbkdf2Kek = await deriveKekFromPassphrase(
        options.passphrase,
        kdfSalt,
        pbkdf2Iterations,
        ["encrypt"],
      );
      const wrapIv = randomBytes(ANKRED_GCM_IV_BYTES);
      const wrappedBuf = await subtle.encrypt(
        {
          name: "AES-GCM",
          iv: wrapIv,
          additionalData: utf8Bytes(ANKRED_DEK_WRAP_PBKDF2_AAD),
          tagLength: 128,
        },
        pbkdf2Kek,
        rawDek,
      );

      keyWraps.push({
        kind: "pbkdf2-sha256",
        kdfSalt: bytesToBase64(kdfSalt),
        iterations: pbkdf2Iterations,
        wrapIv: bytesToBase64(wrapIv),
        wrappedDek: bytesToBase64(new Uint8Array(wrappedBuf)),
      });
    }

    return {
      schema: ANKRED_E2EE_SUMMARY_SCHEMA,
      producer: "money-keeper",
      exportedAt: options.exportedAt ?? new Date().toISOString(),
      keyWraps,
      payloadIv: bytesToBase64(payloadIv),
      ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
    };
  } finally {
    // 生 DEK バッファをメモリ上でゼロクリアする
    rawDek.fill(0);
  }
}

/** 封筒 JSON またはオブジェクトの構造・パラメータを厳格検証する */
export function parseAndValidateSummaryEnvelope(
  input: string | unknown,
): AnkredEncryptedSummaryEnvelopeV1 {
  const raw: unknown = typeof input === "string" ? JSON.parse(input) : input;
  if (!isPlainRecord(raw)) {
    throw new Error("暗号化サマリー封筒の形式が不正です。");
  }
  if (raw.schema !== ANKRED_E2EE_SUMMARY_SCHEMA) {
    throw new Error("未対応のサマリー封筒スキーマです。");
  }
  if (raw.producer !== "money-keeper") {
    throw new Error("未対応のサマリー送信元（producer）です。");
  }
  if (
    typeof raw.exportedAt !== "string" ||
    raw.exportedAt.trim().length === 0
  ) {
    throw new Error("exportedAt が不正です。");
  }
  if (typeof raw.payloadIv !== "string" || typeof raw.ciphertext !== "string") {
    throw new Error("payloadIv または ciphertext が欠落しています。");
  }

  const payloadIvBytes = decodeBase64Flexible(raw.payloadIv);
  const cipherBytes = decodeBase64Flexible(raw.ciphertext);
  if (!payloadIvBytes || payloadIvBytes.byteLength !== ANKRED_GCM_IV_BYTES) {
    throw new Error("payloadIv の長さが不正です（12 バイトが必要です）。");
  }
  if (!cipherBytes || cipherBytes.byteLength < 16) {
    throw new Error("ciphertext が不正です。");
  }

  if (!Array.isArray(raw.keyWraps) || raw.keyWraps.length === 0) {
    throw new Error("keyWraps が空または不正です。");
  }

  const keyWraps: AnkredKeyWrapV1[] = raw.keyWraps.map((entry, idx) => {
    if (!isPlainRecord(entry)) {
      throw new Error(`keyWraps[${idx}] が不正です。`);
    }
    if (entry.kind === "webauthn-prf") {
      if (
        typeof entry.rpId !== "string" ||
        !entry.rpId.trim() ||
        typeof entry.credentialId !== "string" ||
        !entry.credentialId.trim() ||
        typeof entry.prfSalt !== "string" ||
        typeof entry.wrapIv !== "string" ||
        typeof entry.wrappedDek !== "string"
      ) {
        throw new Error(
          `keyWraps[${idx}] (webauthn-prf) のフィールドが不正です。`,
        );
      }
      const prfSalt = decodeBase64Flexible(entry.prfSalt);
      const wrapIv = decodeBase64Flexible(entry.wrapIv);
      const wrappedDek = decodeBase64Flexible(entry.wrappedDek);
      if (
        !prfSalt ||
        prfSalt.byteLength < 16 ||
        !wrapIv ||
        wrapIv.byteLength !== ANKRED_GCM_IV_BYTES ||
        !wrappedDek ||
        wrappedDek.byteLength < ANKRED_DEK_BYTES + 16
      ) {
        throw new Error(
          `keyWraps[${idx}] (webauthn-prf) の暗号パラメータ長が不正です。`,
        );
      }
      return {
        kind: "webauthn-prf",
        rpId: entry.rpId,
        credentialId: entry.credentialId,
        prfSalt: entry.prfSalt,
        wrapIv: entry.wrapIv,
        wrappedDek: entry.wrappedDek,
      };
    }

    if (entry.kind === "pbkdf2-sha256") {
      if (
        typeof entry.kdfSalt !== "string" ||
        !isValidSummaryPbkdf2Iterations(entry.iterations) ||
        typeof entry.wrapIv !== "string" ||
        typeof entry.wrappedDek !== "string"
      ) {
        throw new Error(
          `keyWraps[${idx}] (pbkdf2-sha256) の反復回数またはフィールドが許容範囲外です。`,
        );
      }
      const kdfSalt = decodeBase64Flexible(entry.kdfSalt);
      const wrapIv = decodeBase64Flexible(entry.wrapIv);
      const wrappedDek = decodeBase64Flexible(entry.wrappedDek);
      if (
        !kdfSalt ||
        kdfSalt.byteLength !== ANKRED_PBKDF2_SALT_BYTES ||
        !wrapIv ||
        wrapIv.byteLength !== ANKRED_GCM_IV_BYTES ||
        !wrappedDek ||
        wrappedDek.byteLength < ANKRED_DEK_BYTES + 16
      ) {
        throw new Error(
          `keyWraps[${idx}] (pbkdf2-sha256) の暗号パラメータ長が不正です。`,
        );
      }
      return {
        kind: "pbkdf2-sha256",
        kdfSalt: entry.kdfSalt,
        iterations: entry.iterations,
        wrapIv: entry.wrapIv,
        wrappedDek: entry.wrappedDek,
      };
    }

    throw new Error(`未対応の keyWrap 種別です（index=${idx}）。`);
  });

  return {
    schema: ANKRED_E2EE_SUMMARY_SCHEMA,
    producer: "money-keeper",
    exportedAt: raw.exportedAt,
    keyWraps,
    payloadIv: raw.payloadIv,
    ciphertext: raw.ciphertext,
  };
}

function validateDecryptedPayload(raw: unknown): MoneyKeeperSummaryPayloadV1 {
  if (!isPlainRecord(raw)) {
    throw new Error("復号ペイロードの形式が不正です。");
  }
  if (raw.schema !== MONEY_KEEPER_SUMMARY_PAYLOAD_SCHEMA) {
    throw new Error("復号ペイロードのスキーマ識別子が一致しません。");
  }
  if (
    typeof raw.generatedAt !== "string" ||
    typeof raw.yearMonth !== "string" ||
    typeof raw.totalAssetsYen !== "number" ||
    !Number.isFinite(raw.totalAssetsYen) ||
    typeof raw.activeAccountCount !== "number" ||
    !Number.isInteger(raw.activeAccountCount) ||
    typeof raw.monthlyIncomeYen !== "number" ||
    !Number.isFinite(raw.monthlyIncomeYen) ||
    typeof raw.monthlyExpenseYen !== "number" ||
    !Number.isFinite(raw.monthlyExpenseYen) ||
    typeof raw.monthlyNetYen !== "number" ||
    !Number.isFinite(raw.monthlyNetYen) ||
    !Array.isArray(raw.budgets) ||
    !Array.isArray(raw.recurringItems)
  ) {
    throw new Error("復号ペイロードの必須フィールドが不正です。");
  }

  return raw as unknown as MoneyKeeperSummaryPayloadV1;
}

async function decryptPayloadWithRawDek(
  envelope: AnkredEncryptedSummaryEnvelopeV1,
  rawDek: Uint8Array,
): Promise<MoneyKeeperSummaryPayloadV1> {
  if (rawDek.byteLength !== ANKRED_DEK_BYTES) {
    throw new Error("復号された DEK 長が不正です。");
  }
  const subtle = getCryptoSubtle();
  const payloadIv = decodeBase64Flexible(envelope.payloadIv);
  const ciphertext = decodeBase64Flexible(envelope.ciphertext);
  if (!payloadIv || !ciphertext) {
    throw new Error("封筒の Base64 デコードに失敗しました。");
  }

  const dekKey = await subtle.importKey(
    "raw",
    toArrayBufferView(rawDek),
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const plainBuf = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBufferView(payloadIv),
      additionalData: utf8Bytes(ANKRED_SUMMARY_PAYLOAD_AAD),
      tagLength: 128,
    },
    dekKey,
    toArrayBufferView(ciphertext),
  );

  const parsed: unknown = JSON.parse(
    TEXT_DECODER.decode(new Uint8Array(plainBuf)),
  );
  return validateDecryptedPayload(parsed);
}

/**
 * リカバリパスフレーズ（PBKDF2-HMAC-SHA-256 経路）で E2EE サマリー封筒を復号・検証する
 */
export async function decryptSummaryWithPassphrase(
  envelopeOrJson: AnkredEncryptedSummaryEnvelopeV1 | string,
  passphrase: string,
): Promise<MoneyKeeperSummaryPayloadV1> {
  const envelope = parseAndValidateSummaryEnvelope(envelopeOrJson);
  const wrap = envelope.keyWraps.find(
    (item): item is AnkredKeyWrapPbkdf2V1 => item.kind === "pbkdf2-sha256",
  );
  if (!wrap) {
    throw new Error("封筒に pbkdf2-sha256 鍵ラップが含まれていません。");
  }

  const kdfSalt = decodeBase64Flexible(wrap.kdfSalt);
  const wrapIv = decodeBase64Flexible(wrap.wrapIv);
  const wrappedDek = decodeBase64Flexible(wrap.wrappedDek);
  if (!kdfSalt || !wrapIv || !wrappedDek) {
    throw new Error("PBKDF2 鍵ラップの Base64 データが破損しています。");
  }

  const subtle = getCryptoSubtle();
  const kek = await deriveKekFromPassphrase(
    passphrase,
    kdfSalt,
    wrap.iterations,
    ["decrypt"],
  );
  const rawDekBuf = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBufferView(wrapIv),
      additionalData: utf8Bytes(ANKRED_DEK_WRAP_PBKDF2_AAD),
      tagLength: 128,
    },
    kek,
    toArrayBufferView(wrappedDek),
  );

  const rawDek = new Uint8Array(rawDekBuf);
  try {
    return await decryptPayloadWithRawDek(envelope, rawDek);
  } finally {
    rawDek.fill(0);
  }
}

/**
 * WebAuthn PRF 32B シークレット出力（HKDF-SHA-256 経路）で E2EE サマリー封筒を復号・検証する
 */
export async function decryptSummaryWithPrfSecret(
  envelopeOrJson: AnkredEncryptedSummaryEnvelopeV1 | string,
  prfSecret: Uint8Array,
  credentialId?: string,
): Promise<MoneyKeeperSummaryPayloadV1> {
  const envelope = parseAndValidateSummaryEnvelope(envelopeOrJson);
  if (prfSecret.byteLength !== 32) {
    throw new Error("PRF シークレット出力は 32 バイトである必要があります。");
  }

  const wrap = envelope.keyWraps.find(
    (item): item is AnkredKeyWrapWebAuthnPrfV1 =>
      item.kind === "webauthn-prf" &&
      (credentialId === undefined || item.credentialId === credentialId),
  );
  if (!wrap) {
    throw new Error("一致する webauthn-prf 鍵ラップが見つかりません。");
  }

  const prfSalt = decodeBase64Flexible(wrap.prfSalt);
  const wrapIv = decodeBase64Flexible(wrap.wrapIv);
  const wrappedDek = decodeBase64Flexible(wrap.wrappedDek);
  if (!prfSalt || !wrapIv || !wrappedDek) {
    throw new Error("WebAuthn PRF 鍵ラップの Base64 データが破損しています。");
  }

  const subtle = getCryptoSubtle();
  const kek = await deriveKekFromPrfSecret(prfSecret, prfSalt, ["decrypt"]);
  const rawDekBuf = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBufferView(wrapIv),
      additionalData: utf8Bytes(ANKRED_DEK_WRAP_PRF_AAD),
      tagLength: 128,
    },
    kek,
    toArrayBufferView(wrappedDek),
  );

  const rawDek = new Uint8Array(rawDekBuf);
  try {
    return await decryptPayloadWithRawDek(envelope, rawDek);
  } finally {
    rawDek.fill(0);
  }
}

// =============================================================================
// ブラウザ WebAuthn パスキー登録・PRF 評価ヘルパー
// =============================================================================

/**
 * 現在の実行ホスト名に応じて WebAuthn RP ID を解決する
 *
 * `ank.red` および `*.ank.red` では既定の `"ank.red"` を使用し、
 * `localhost` / `127.0.0.1` 開発環境や外部プレビューホストでは現在ホスト名へ切り替える。
 */
export function resolvePasskeyRpId(hostname?: string): string {
  const rawHost =
    hostname ?? (typeof window !== "undefined" ? window.location.hostname : "");
  const normalized = rawHost.trim().toLowerCase();
  if (!normalized) {
    return ANKRED_PASSKEY_DEFAULT_RP_ID;
  }
  if (
    normalized === ANKRED_PASSKEY_DEFAULT_RP_ID ||
    normalized.endsWith(`.${ANKRED_PASSKEY_DEFAULT_RP_ID}`)
  ) {
    return ANKRED_PASSKEY_DEFAULT_RP_ID;
  }
  return normalized;
}

/** 実行環境が WebAuthn API（PublicKeyCredential）をサポートしているか判定する */
export function isWebAuthnAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.credentials !== "undefined" &&
    typeof navigator.credentials.create === "function" &&
    typeof navigator.credentials.get === "function"
  );
}

/** 新規の 32 バイト WebAuthn PRF 用ランダムソルトを生成する */
export function generatePasskeyPrfSalt(): Uint8Array<ArrayBuffer> {
  return randomBytes(ANKRED_PRF_SALT_BYTES);
}

/** 登録済みパスキーの公開メタ情報をストレージから読み込む */
export function loadSavedPasskeyMeta(
  storage?: StorageLike,
): AnkredPasskeyMeta | null {
  const store =
    storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  if (!store) {
    return null;
  }
  try {
    const raw = store.getItem(ANKRED_PASSKEY_META_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) {
      return null;
    }
    if (
      typeof parsed.credentialId !== "string" ||
      !parsed.credentialId.trim() ||
      typeof parsed.rpId !== "string" ||
      !parsed.rpId.trim()
    ) {
      return null;
    }
    return {
      credentialId: parsed.credentialId,
      rpId: parsed.rpId,
      prfSupported: Boolean(parsed.prfSupported),
      registeredAt:
        typeof parsed.registeredAt === "string"
          ? parsed.registeredAt
          : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/** 登録済みパスキーの公開メタ情報をストレージへ保存する */
export function savePasskeyMeta(
  meta: AnkredPasskeyMeta,
  storage?: StorageLike,
): void {
  const store =
    storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  if (!store) {
    return;
  }
  try {
    store.setItem(ANKRED_PASSKEY_META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // ストレージ制限環境では無視する
  }
}

/** 保存済みパスキー公開メタ情報を削除する */
export function clearSavedPasskeyMeta(storage?: StorageLike): void {
  const store =
    storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  if (!store) {
    return;
  }
  try {
    store.removeItem(ANKRED_PASSKEY_META_STORAGE_KEY);
  } catch {
    // 無視
  }
}

/**
 * `ank.red` 共通パスキー（PRF 拡張付き）をブラウザで新規登録する
 */
export async function registerAnkredPasskey(
  options: {
    rpId?: string;
    userLabel?: string;
  } = {},
): Promise<AnkredPasskeyMeta> {
  if (!isWebAuthnAvailable()) {
    throw new Error("このブラウザは WebAuthn パスキーに対応していません。");
  }

  const rpId = options.rpId ?? resolvePasskeyRpId();
  const challenge = randomBytes(32);
  const userId = randomBytes(16);
  const userLabel = options.userLabel?.trim() || "ANKRED User";

  const creationOptions: CredentialCreationOptions = {
    publicKey: {
      challenge,
      rp: {
        id: rpId,
        name: "ANKRED",
      },
      user: {
        id: userId,
        name: userLabel,
        displayName: userLabel,
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "required",
      },
      timeout: 60_000,
      attestation: "none",
      extensions: {
        prf: {},
      } as AuthenticationExtensionsClientInputs & PrfExtensionInputs,
    },
  };

  const credential = (await navigator.credentials.create(
    creationOptions,
  )) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error("パスキー登録がキャンセルされました。");
  }

  const extResults =
    credential.getClientExtensionResults() as AuthenticationExtensionsClientOutputs &
      PrfExtensionOutputs;
  const meta: AnkredPasskeyMeta = {
    credentialId: bytesToBase64(new Uint8Array(credential.rawId)),
    rpId,
    prfSupported: Boolean(extResults.prf?.enabled),
    registeredAt: new Date().toISOString(),
  };
  savePasskeyMeta(meta);
  return meta;
}

/**
 * 登録済みパスキーで WebAuthn PRF 拡張を評価し、32 バイトシークレットを取得する
 */
export async function evaluateAnkredPasskeyPrf(
  credentialId: string,
  prfSalt: Uint8Array,
  rpId: string = resolvePasskeyRpId(),
): Promise<Uint8Array<ArrayBuffer>> {
  if (!isWebAuthnAvailable()) {
    throw new Error("このブラウザは WebAuthn パスキーに対応していません。");
  }
  const credIdBytes = decodeBase64Flexible(credentialId);
  if (!credIdBytes) {
    throw new Error("保存されているパスキー ID が不正です。");
  }

  const requestOptions: CredentialRequestOptions = {
    publicKey: {
      challenge: randomBytes(32),
      rpId,
      allowCredentials: [
        {
          type: "public-key",
          id: toArrayBufferView(credIdBytes),
        },
      ],
      userVerification: "required",
      timeout: 60_000,
      extensions: {
        prf: {
          eval: {
            first: toArrayBufferView(prfSalt),
          },
        },
      } as AuthenticationExtensionsClientInputs & PrfExtensionInputs,
    },
  };

  const assertion = (await navigator.credentials.get(
    requestOptions,
  )) as PublicKeyCredential | null;

  if (!assertion) {
    throw new Error("パスキー認証がキャンセルされました。");
  }

  const extResults =
    assertion.getClientExtensionResults() as AuthenticationExtensionsClientOutputs &
      PrfExtensionOutputs;
  const firstResult = extResults.prf?.results?.first;
  if (!firstResult || firstResult.byteLength !== 32) {
    throw new Error(
      "この認証器またはブラウザでは WebAuthn PRF 拡張による鍵導出が利用できません。リカバリパスフレーズをご利用ください。",
    );
  }

  return toArrayBufferView(new Uint8Array(firstResult));
}
