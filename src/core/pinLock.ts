/**
 * Web Crypto API ベースの暗証番号（PIN）ハッシュ生成・定数時間検証・ロックアウト管理モジュール
 *
 * `PBKDF2-HMAC-SHA-256`（16 バイトランダム salt・反復回数 210,000）と
 * 定数時間バイト比較、および連続失敗時の指数バックオフロックアウトにより、
 * ローカル環境での端末ロック安全性を担保する。
 */

import { DEFAULT_PIN_ITERATIONS } from "./types";

/** ランダムソルト長（16 バイト = 128 bit） */
export const PIN_SALT_BYTES = 16;

/** PBKDF2 導出鍵長（32 バイト = 256 bit） */
export const PIN_DERIVED_BYTES = 32;

/** 既定の PBKDF2 反復回数 */
export const PIN_PBKDF2_ITERATIONS = DEFAULT_PIN_ITERATIONS;

/** PBKDF2 反復回数の安全下限 */
export const PIN_MIN_ITERATIONS = 100_000;

/** PBKDF2 反復回数の安全上限（DoS 防止） */
export const PIN_MAX_ITERATIONS = 600_000;

/** ロックアウトを発動する連続失敗回数閾値 */
export const PIN_LOCKOUT_THRESHOLD = 5;

/** 初回ロックアウトの待機秒数（30 秒） */
export const PIN_LOCKOUT_BASE_SECONDS = 30;

/** 段階的ロックアウトの最大待機秒数（15 分） */
export const PIN_LOCKOUT_MAX_SECONDS = 900;

/** localStorage へ失敗回数・ロック解除時刻を保存するキー */
export const CACHE_KEY_PIN_LOCKOUT = "mk:pin-lockout";

/** PIN の最小・最大文字数 */
export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 32;

/** 永続化用の PIN ハッシュレコード */
export interface PinCredentialRecord {
  pinHash: string;
  pinSalt: string;
  pinIterations: number;
}

/** PIN 認証の試行回数・ロックアウト状態 */
export interface PinLockoutState {
  /** 連続失敗回数 */
  failedAttempts: number;
  /** ロックアウト解除時刻（UNIX エポック ms・未ロック時は `0`） */
  lockedUntilMs: number;
}

/**
 * `pinIterations` が安全な整数範囲（`PIN_MIN_ITERATIONS`〜`PIN_MAX_ITERATIONS`）内かを判定する
 */
export function isValidPinIterations(
  iterations: unknown,
): iterations is number {
  return (
    typeof iterations === "number" &&
    Number.isInteger(iterations) &&
    iterations >= PIN_MIN_ITERATIONS &&
    iterations <= PIN_MAX_ITERATIONS
  );
}

/**
 * 連続失敗回数に応じたロックアウト待機時間（ミリ秒）を算出する
 *
 * 5 回連続失敗で 30 秒、以降 60 秒 → 120 秒 → 240 秒 → 480 秒 → 最大 900 秒へ段階的延長する。
 */
export function calculatePinLockoutDurationMs(failedAttempts: number): number {
  if (
    !Number.isInteger(failedAttempts) ||
    failedAttempts < PIN_LOCKOUT_THRESHOLD
  ) {
    return 0;
  }
  const exponent = Math.min(failedAttempts - PIN_LOCKOUT_THRESHOLD, 10);
  const seconds = Math.min(
    PIN_LOCKOUT_BASE_SECONDS * 2 ** exponent,
    PIN_LOCKOUT_MAX_SECONDS,
  );
  return seconds * 1000;
}

/** 初期（未ロック）状態のロックアウトレコードを返す */
export function createEmptyPinLockoutState(): PinLockoutState {
  return { failedAttempts: 0, lockedUntilMs: 0 };
}

/** 現在時刻に対するロックアウト残時間（ミリ秒・未ロック時は `0`）を返す */
export function getPinLockoutRemainingMs(
  state: PinLockoutState,
  nowMs: number = Date.now(),
): number {
  if (!Number.isFinite(state.lockedUntilMs) || state.lockedUntilMs <= nowMs) {
    return 0;
  }
  return state.lockedUntilMs - nowMs;
}

/** 現在時刻に対するロックアウト残秒数（切り上げ整数・未ロック時は `0`）を返す */
export function getPinLockoutRemainingSeconds(
  state: PinLockoutState,
  nowMs: number = Date.now(),
): number {
  const remainingMs = getPinLockoutRemainingMs(state, nowMs);
  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

/** PIN 失敗を 1 回記録し、新しいロックアウト状態を返す */
export function recordPinFailure(
  state: PinLockoutState,
  nowMs: number = Date.now(),
): PinLockoutState {
  const prevAttempts =
    Number.isInteger(state.failedAttempts) && state.failedAttempts >= 0
      ? state.failedAttempts
      : 0;
  const failedAttempts = prevAttempts + 1;
  const durationMs = calculatePinLockoutDurationMs(failedAttempts);
  return {
    failedAttempts,
    lockedUntilMs: durationMs > 0 ? nowMs + durationMs : 0,
  };
}

/** ストレージ保存文字列から `PinLockoutState` を安全に復元する */
export function parsePinLockoutState(raw: string | null): PinLockoutState {
  if (!raw || typeof raw !== "string") {
    return createEmptyPinLockoutState();
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return createEmptyPinLockoutState();
    }
    const rec = parsed as Record<string, unknown>;
    const failedAttempts =
      typeof rec.failedAttempts === "number" &&
      Number.isInteger(rec.failedAttempts) &&
      rec.failedAttempts >= 0
        ? rec.failedAttempts
        : 0;
    const lockedUntilMs =
      typeof rec.lockedUntilMs === "number" &&
      Number.isFinite(rec.lockedUntilMs) &&
      rec.lockedUntilMs >= 0
        ? rec.lockedUntilMs
        : 0;
    return { failedAttempts, lockedUntilMs };
  } catch {
    return createEmptyPinLockoutState();
  }
}

/** `PinLockoutState` をストレージ保存用 JSON 文字列へシリアライズする */
export function serializePinLockoutState(state: PinLockoutState): string {
  return JSON.stringify({
    failedAttempts: Math.max(0, Math.trunc(state.failedAttempts)),
    lockedUntilMs:
      Number.isFinite(state.lockedUntilMs) && state.lockedUntilMs > 0
        ? Math.trunc(state.lockedUntilMs)
        : 0,
  });
}

/** Uint8Array を Base64 文字列へ変換する */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/** Base64 文字列を Uint8Array へ変換する（不正入力時は `null`） */
export function base64ToBytes(base64: string): Uint8Array | null {
  if (typeof base64 !== "string" || base64.length === 0) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 !== 0) {
    return null;
  }
  try {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * 2 つのバイト列を定数時間で比較する
 *
 * 長さが異なる場合も早期リターンせず、ダミー比較を行ってタイミング差を抑える。
 */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const byteA = i < a.length ? a[i] : 0;
    const byteB = i < b.length ? b[i] : 0;
    diff |= byteA ^ byteB;
  }
  return diff === 0;
}

/**
 * PIN 入力形式の妥当性を検証する（問題なければ `null`、不備があればエラーメッセージ）
 */
export function validatePinFormat(pin: string): string | null {
  if (typeof pin !== "string") {
    return "暗証番号を入力してください。";
  }
  if (pin.length < PIN_MIN_LENGTH) {
    return `暗証番号は ${PIN_MIN_LENGTH} 文字以上で入力してください。`;
  }
  if (pin.length > PIN_MAX_LENGTH) {
    return `暗証番号は ${PIN_MAX_LENGTH} 文字以下で入力してください。`;
  }
  if (/^\s+$/.test(pin) || /[\r\n\0]/.test(pin)) {
    return "暗証番号に空白のみまたは制御文字は使用できません。";
  }
  return null;
}

function getSubtleCrypto(): SubtleCrypto {
  if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.subtle) {
    throw new Error("Web Crypto API (SubtleCrypto) が利用できない環境です。");
  }
  return globalThis.crypto.subtle;
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(bytes.byteLength);
  const copy = new Uint8Array(buffer);
  copy.set(bytes);
  return copy;
}

async function derivePinHashBytes(
  pin: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const subtle = getSubtleCrypto();
  const encoder = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    "raw",
    toArrayBufferView(encoder.encode(pin)),
    { name: "PBKDF2" },
    false,
    ["deriveBits"],
  );

  const derivedBits = await subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: toArrayBufferView(salt),
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    PIN_DERIVED_BYTES * 8,
  );

  return new Uint8Array(derivedBits);
}

/**
 * 新しい PIN から 16 バイトランダムソルトと PBKDF2-HMAC-SHA-256 ハッシュレコードを生成する
 */
export async function createPinRecord(
  pin: string,
  iterations: number = PIN_PBKDF2_ITERATIONS,
): Promise<PinCredentialRecord> {
  const validationError = validatePinFormat(pin);
  if (validationError) {
    throw new Error(validationError);
  }
  if (!isValidPinIterations(iterations)) {
    throw new Error(
      `PBKDF2 の反復回数は ${PIN_MIN_ITERATIONS.toLocaleString()}〜${PIN_MAX_ITERATIONS.toLocaleString()} の整数である必要があります。`,
    );
  }

  const salt = new Uint8Array(PIN_SALT_BYTES);
  globalThis.crypto.getRandomValues(salt);
  const hashBytes = await derivePinHashBytes(pin, salt, iterations);

  return {
    pinHash: bytesToBase64(hashBytes),
    pinSalt: bytesToBase64(salt),
    pinIterations: iterations,
  };
}

/**
 * 入力された PIN を保存済みレコードと定数時間比較で検証する
 */
export async function verifyPin(
  pin: string,
  record: Partial<PinCredentialRecord>,
): Promise<boolean> {
  if (typeof pin !== "string" || pin.length === 0) {
    return false;
  }
  if (
    typeof record.pinHash !== "string" ||
    typeof record.pinSalt !== "string" ||
    !isValidPinIterations(record.pinIterations)
  ) {
    return false;
  }

  const expectedHash = base64ToBytes(record.pinHash);
  const salt = base64ToBytes(record.pinSalt);
  if (
    !expectedHash ||
    !salt ||
    expectedHash.length !== PIN_DERIVED_BYTES ||
    salt.length !== PIN_SALT_BYTES
  ) {
    return false;
  }

  try {
    const candidateHash = await derivePinHashBytes(
      pin,
      salt,
      record.pinIterations,
    );
    return constantTimeEqual(candidateHash, expectedHash);
  } catch {
    return false;
  }
}
