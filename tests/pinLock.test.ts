import { describe, expect, test } from "bun:test";
import {
  base64ToBytes,
  calculatePinLockoutDurationMs,
  constantTimeEqual,
  createEmptyPinLockoutState,
  createPinRecord,
  getPinLockoutRemainingSeconds,
  isValidPinIterations,
  parsePinLockoutState,
  PIN_MAX_ITERATIONS,
  PIN_MIN_ITERATIONS,
  PIN_PBKDF2_ITERATIONS,
  PIN_SALT_BYTES,
  recordPinFailure,
  serializePinLockoutState,
  validatePinFormat,
  verifyPin,
} from "../src/core/pinLock.ts";

describe("pinLock: PBKDF2-HMAC-SHA-256 認証", () => {
  test("16 バイトランダム salt と 210,000 回反復で PIN ハッシュを生成・検証できる", async () => {
    const rec1 = await createPinRecord("2580");
    const rec2 = await createPinRecord("2580");

    expect(rec1.pinIterations).toBe(PIN_PBKDF2_ITERATIONS);
    expect(rec1.pinIterations).toBe(210_000);

    const salt1 = base64ToBytes(rec1.pinSalt);
    const salt2 = base64ToBytes(rec2.pinSalt);
    expect(salt1?.length).toBe(PIN_SALT_BYTES);
    expect(salt2?.length).toBe(PIN_SALT_BYTES);
    // ランダムソルトにより同一 PIN でも毎回異なるソルト・ハッシュになる
    expect(rec1.pinSalt).not.toBe(rec2.pinSalt);
    expect(rec1.pinHash).not.toBe(rec2.pinHash);

    expect(await verifyPin("2580", rec1)).toBe(true);
    expect(await verifyPin("2580", rec2)).toBe(true);
    expect(await verifyPin("2581", rec1)).toBe(false);
    expect(await verifyPin("258", rec1)).toBe(false);
    expect(await verifyPin("25800", rec1)).toBe(false);
  });

  test("定数時間バイト比較が一致・不一致・長さ差異を正確に判定する", () => {
    const a = new Uint8Array([1, 2, 3, 4]);
    const b = new Uint8Array([1, 2, 3, 4]);
    const c = new Uint8Array([1, 2, 3, 5]);
    const d = new Uint8Array([1, 2, 3]);

    expect(constantTimeEqual(a, b)).toBe(true);
    expect(constantTimeEqual(a, c)).toBe(false);
    expect(constantTimeEqual(a, d)).toBe(false);
    expect(constantTimeEqual(new Uint8Array(0), new Uint8Array(0))).toBe(true);
  });

  test("不正形式 PIN の拒否と破損レコードへの安全な false 返却", async () => {
    expect(validatePinFormat("123")).not.toBeNull();
    expect(validatePinFormat("    ")).not.toBeNull();
    expect(validatePinFormat("1234\n")).not.toBeNull();
    expect(validatePinFormat("1234")).toBeNull();

    await expect(createPinRecord("12")).rejects.toThrow();

    expect(
      await verifyPin("", {
        pinHash: "a",
        pinSalt: "b",
        pinIterations: 210_000,
      }),
    ).toBe(false);
    expect(
      await verifyPin("1234", {
        pinHash: "invalid!",
        pinSalt: "invalid!",
        pinIterations: 210_000,
      }),
    ).toBe(false);
    expect(await verifyPin("1234", {})).toBe(false);
  });

  test("[MK-03] pinIterations の厳格範囲（100,000〜600,000 整数）と段階的ロックアウト計算", async () => {
    expect(PIN_MIN_ITERATIONS).toBe(100_000);
    expect(PIN_MAX_ITERATIONS).toBe(600_000);
    expect(isValidPinIterations(100_000)).toBe(true);
    expect(isValidPinIterations(600_000)).toBe(true);
    expect(isValidPinIterations(1)).toBe(false);
    expect(isValidPinIterations(99_999)).toBe(false);
    expect(isValidPinIterations(600_001)).toBe(false);
    expect(isValidPinIterations(1_000_000_000)).toBe(false);
    expect(isValidPinIterations(210_000.5)).toBe(false);

    await expect(createPinRecord("2580", 1)).rejects.toThrow();
    await expect(createPinRecord("2580", 600_001)).rejects.toThrow();

    const validRec = await createPinRecord("2580");
    expect(await verifyPin("2580", { ...validRec, pinIterations: 1 })).toBe(
      false,
    );
    expect(
      await verifyPin("2580", { ...validRec, pinIterations: 1_000_000_000 }),
    ).toBe(false);

    // 段階的ロックアウト: 4 回まで 0 秒、5 回目 30 秒、6 回目 60 秒、7 回目 120 秒、上限 900 秒
    expect(calculatePinLockoutDurationMs(4)).toBe(0);
    expect(calculatePinLockoutDurationMs(5)).toBe(30_000);
    expect(calculatePinLockoutDurationMs(6)).toBe(60_000);
    expect(calculatePinLockoutDurationMs(7)).toBe(120_000);
    expect(calculatePinLockoutDurationMs(12)).toBe(900_000);

    let lockout = createEmptyPinLockoutState();
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 4; i++) {
      lockout = recordPinFailure(lockout, t0);
      expect(getPinLockoutRemainingSeconds(lockout, t0)).toBe(0);
    }
    lockout = recordPinFailure(lockout, t0);
    expect(lockout.failedAttempts).toBe(5);
    expect(getPinLockoutRemainingSeconds(lockout, t0)).toBe(30);
    expect(getPinLockoutRemainingSeconds(lockout, t0 + 29_500)).toBe(1);
    expect(getPinLockoutRemainingSeconds(lockout, t0 + 30_000)).toBe(0);

    const restored = parsePinLockoutState(serializePinLockoutState(lockout));
    expect(restored).toEqual(lockout);
  });
});
