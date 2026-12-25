/**
 * Svelte 5 `$state` Proxy を想定した `structuredClone` トラップ検証テスト
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { createProxyTrapMock } from "@ankred/toolkit-dev/testing";
import type {
  AccountMappingRule,
  CategoryMappingRule,
  CustomPage,
  ImportMappingRule,
  Transaction,
} from "../src/core/types.ts";
import type { safeDeepClone as safeDeepCloneFn } from "../src/states/ledgerHelpers.svelte.ts";

let safeDeepClone: typeof safeDeepCloneFn;

beforeAll(async () => {
  const mod = await import("../src/states/ledgerHelpers.svelte.ts");
  safeDeepClone = mod.safeDeepClone;
});

/** 全階層を再帰的に Proxy でラップして `$state` Proxy と同等のクローン拒否を再現する */
const deepProxy = createProxyTrapMock;

describe("structuredClone Proxy トラップ防御（safeDeepClone）", () => {
  test("深く Proxy 化された Transaction 配列は素の structuredClone で失敗し、safeDeepClone 経由で通過する", () => {
    const raw: Transaction[] = [
      {
        id: "tx-proxy-1",
        date: "2026-12-01",
        type: "expense",
        amount: 1200,
        accountId: "acc-bank-main",
        categoryId: "cat-exp-food",
        payee: "テスト食堂",
        description: "昼食",
        rawEventIds: ["raw-1", "raw-2"],
        reconciliationKind: "duplicate",
        reconciliationMeta: {
          viaAccounts: ["デビット"],
          pattern: "duplicate",
        },
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    const proxied = deepProxy(raw);

    expect(() => structuredClone(proxied)).toThrow();

    const unwrapped = safeDeepClone(proxied);
    expect(() => structuredClone(unwrapped)).not.toThrow();
    expect(unwrapped).toEqual(raw);
    expect(unwrapped[0]?.rawEventIds).not.toBe(raw[0]?.rawEventIds);
  });

  test("深く Proxy 化された CustomPage（入れ子 widgets 配列）を安全にプレーン化する", () => {
    const page: CustomPage = {
      id: "page-proxy-1",
      slug: "proxy-test",
      title: "テスト",
      icon: "article",
      widgets: [
        {
          id: "w-1",
          title: "残高",
          span: "half",
          markdown: "{{使える残高}}",
          sortOrder: 0,
          enabled: true,
        },
      ],
      sortOrder: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const proxied = deepProxy(page);

    expect(() => structuredClone(proxied)).toThrow();

    const unwrapped = safeDeepClone(proxied);
    expect(() => structuredClone(unwrapped)).not.toThrow();
    expect(unwrapped).toEqual(page);
  });

  test("Discriminated Union の ImportMappingRule（口座・カテゴリ）も Proxy 解除後に構造を完全保持する", () => {
    const accountRule: AccountMappingRule = {
      id: "map-acc-1",
      kind: "account",
      sourceKey: "テスト銀行",
      action: "create",
      accountCategoryId: "acc-cat-bank-cash",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const categoryRule: CategoryMappingRule = {
      id: "map-cat-1",
      kind: "category",
      sourceKey: "食費 > 外食",
      categoryKind: "expense",
      action: "custom_name",
      customCategoryName: "食費 / 外食",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const rules: ImportMappingRule[] = [accountRule, categoryRule];
    const proxied = deepProxy(rules);

    expect(() => structuredClone(proxied)).toThrow();

    const unwrapped = safeDeepClone(proxied);
    expect(() => structuredClone(unwrapped)).not.toThrow();
    expect(unwrapped).toEqual(rules);
  });
});
