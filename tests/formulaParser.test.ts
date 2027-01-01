import { describe, expect, test } from "bun:test";
import {
  evaluateFormula,
  MAX_FORMULA_DEPTH,
  MAX_FORMULA_TOKENS,
} from "../src/core/formulaParser.ts";

describe("formulaParser: 安全な数式評価", () => {
  const vars = new Map<string, number>([
    ["総残高", 450_000],
    ["今月の収入", 300_000],
    ["今月の支出", 120_000],
    ["食費", 35_000],
    ["monthly_income", 300_000],
  ]);

  test("四則演算・括弧・単項演算・剰余を正しく計算する", () => {
    expect(evaluateFormula("1 + 2 * 3 - 4 / 2")).toEqual({
      ok: true,
      value: 5,
    });
    expect(evaluateFormula("(10 + 20) * -2 + 5")).toEqual({
      ok: true,
      value: -55,
    });
    expect(evaluateFormula("17 % 5")).toEqual({ ok: true, value: 2 });
    expect(evaluateFormula("+12.5 * 2")).toEqual({ ok: true, value: 25 });
  });

  test("日本語・英語変数および許可済み関数を組み合わせて評価できる", () => {
    expect(evaluateFormula("今月の収入 * 0.2 - 食費", vars)).toEqual({
      ok: true,
      value: 25_000,
    });
    expect(evaluateFormula("SUM(100, 200, AVG(10, 20, 30))")).toEqual({
      ok: true,
      value: 320,
    });
    expect(evaluateFormula("MIN(50, 10, 80) + MAX(5, 25)")).toEqual({
      ok: true,
      value: 35,
    });
    expect(evaluateFormula("ABS(-42) + ROUND(3.14159, 2)")).toEqual({
      ok: true,
      value: 45.14,
    });
    expect(evaluateFormula("FLOOR(3.9) + CEIL(3.1)")).toEqual({
      ok: true,
      value: 7,
    });
  });

  test("constructor / Function / eval / プロトタイプ参照などの悪意ある入力を拒否する", () => {
    const payloads = [
      "constructor",
      "Function('return 1')()",
      "eval('1+1')",
      "__proto__",
      "prototype",
      "window",
      "globalThis",
      "process",
      "SUM(constructor)",
      "toString",
    ];

    for (const payload of payloads) {
      const res = evaluateFormula(payload, { x: 10 });
      expect(res.ok).toBe(false);
    }
  });

  test("ゼロ除算・未定義変数・構文不備を安全にエラー返却する", () => {
    expect(evaluateFormula("100 / 0").ok).toBe(false);
    expect(evaluateFormula("100 / (5 - 5)").ok).toBe(false);
    expect(evaluateFormula("10 % 0").ok).toBe(false);
    expect(evaluateFormula("存在しない変数 + 1", vars).ok).toBe(false);
    expect(evaluateFormula("").ok).toBe(false);
    expect(evaluateFormula("(1 + 2").ok).toBe(false);
    expect(evaluateFormula("1 + * 2").ok).toBe(false);
    expect(evaluateFormula("UNKNOWN_FN(10)").ok).toBe(false);
  });

  test("深すぎる括弧ネストとトークン数超過を制限し DoS を防止する", () => {
    const tooDeep = `${"(".repeat(MAX_FORMULA_DEPTH + 4)}1${")".repeat(MAX_FORMULA_DEPTH + 4)}`;
    const deepRes = evaluateFormula(tooDeep);
    expect(deepRes.ok).toBe(false);

    const tooManyTokens = Array.from(
      { length: MAX_FORMULA_TOKENS },
      () => "1",
    ).join("+");
    const tokenRes = evaluateFormula(tooManyTokens);
    expect(tokenRes.ok).toBe(false);
  });

  test("[MK-18] ROUND の巨大桁数指定や乗算オーバーフローを安全防御する", () => {
    // 範囲外・小数の桁数指定はエラー返却
    expect(evaluateFormula("ROUND(12.345, 999999)").ok).toBe(false);
    expect(evaluateFormula("ROUND(12.345, -1)").ok).toBe(false);
    expect(evaluateFormula("ROUND(12.345, 7)").ok).toBe(false);
    expect(evaluateFormula("ROUND(12.345, 1.5)").ok).toBe(false);

    // 巨大な有限値でも value * 10**6 で Infinity オーバーフローしない
    const huge = evaluateFormula("ROUND(huge_val, 6)", { huge_val: 1e305 });
    expect(huge).toEqual({ ok: true, value: 1e305 });
  });
});
