import { describe, expect, test } from "bun:test";
import {
  base64ToBytes,
  constantTimeEqual,
  createPinRecord,
  PIN_PBKDF2_ITERATIONS,
  PIN_SALT_BYTES,
  validatePinFormat,
  verifyPin,
} from "../src/core/pinLock";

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
});
