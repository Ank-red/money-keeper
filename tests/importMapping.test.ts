import { describe, expect, test } from "bun:test";
import {
  calculateAllAccountBalances,
  calculateMonthlySummary,
} from "../src/core/balance";
import { createDefaultAccounts, createDefaultCategories } from "../src/core/db";
import {
  applyMappingsToRawEvents,
  buildAccountMappingDrafts,
  buildAccountMappingRuleId,
  buildCategoryMappingDrafts,
  buildCategoryMappingRuleId,
  inferAccountTypeFromInstitutionName,
  isUncategorizedMajorCategoryDefault,
  isUnlinkedInstitutionDefault,
} from "../src/core/importMapping";
import { previewRawEventImport } from "../src/core/reconciler";
import type { ImportMappingRule, RawEvent } from "../src/core/types";

const NOW = "2026-12-10T09:00:00.000Z";

function makeMfRaw(
  id: string,
  overrides: Partial<RawEvent> & {
    accountNameHint?: string;
    majorCategory?: string;
    isTransfer?: boolean;
  } = {},
): RawEvent {
  const { accountNameHint, majorCategory, isTransfer, ...rest } = overrides;
  return {
    id,
    source: "moneyforward-csv",
    externalId: `EXT-${id}`,
    importedAt: NOW,
    occurredDate: "2026-12-01",
    amount: -1000,
    description: "",
    payee: "テスト店舗",
    payload: {
      accountNameHint,
      majorCategory,
      categoryHint: majorCategory,
      isTransfer: isTransfer ?? false,
      isCalculationTarget: true,
    },
    ...rest,
  };
}

describe("importMapping: 口座・カテゴリ推定とルール記憶", () => {
  test("保有金融機関名から口座種別を適切に推定する", () => {
    expect(inferAccountTypeFromInstitutionName("住信SBIデビット").type).toBe(
      "debit",
    );
    expect(inferAccountTypeFromInstitutionName("モバイルICOCA").type).toBe(
      "emoney",
    );
    expect(inferAccountTypeFromInstitutionName("ゆめか").type).toBe("emoney");
    expect(inferAccountTypeFromInstitutionName("Kyash").type).toBe("emoney");
    expect(inferAccountTypeFromInstitutionName("ドコモ iD").type).toBe(
      "emoney",
    );
    expect(inferAccountTypeFromInstitutionName("三菱UFJ銀行").type).toBe(
      "bank",
    );
    expect(inferAccountTypeFromInstitutionName("楽天カード").type).toBe(
      "credit",
    );
    expect(inferAccountTypeFromInstitutionName("財布（現金）").type).toBe(
      "cash",
    );
  });

  test("廃止口座や『なし』は既定で口座なし、未分類・現金・カードは既定で未分類になる", () => {
    expect(isUnlinkedInstitutionDefault("なし")).toBe(true);
    expect(isUnlinkedInstitutionDefault("【廃止】旧ゆうちょ銀行")).toBe(true);
    expect(isUnlinkedInstitutionDefault("住信SBIネット銀行")).toBe(false);

    expect(isUncategorizedMajorCategoryDefault("未分類")).toBe(true);
    expect(isUncategorizedMajorCategoryDefault("現金・カード")).toBe(true);
    expect(isUncategorizedMajorCategoryDefault("振替")).toBe(true);
    expect(isUncategorizedMajorCategoryDefault("食費")).toBe(false);
  });

  test("未知の口座・カテゴリを自動推定しつつ、保存済みルールは自動適用（isKnownRule=true）する", () => {
    const accounts = createDefaultAccounts(NOW);
    const categories = createDefaultCategories();
    const cashAcc = accounts[0];
    const foodCat = categories[0];

    const savedRules: ImportMappingRule[] = [
      {
        id: buildAccountMappingRuleId("記憶済み銀行"),
        kind: "account",
        sourceKey: "記憶済み銀行",
        action: "merge",
        targetId: cashAcc.id,
        updatedAt: NOW,
      },
      {
        id: buildCategoryMappingRuleId("外食費", "expense"),
        kind: "category",
        sourceKey: "外食費",
        categoryKind: "expense",
        action: "merge",
        targetId: foodCat.id,
        updatedAt: NOW,
      },
    ];

    const events: RawEvent[] = [
      makeMfRaw("1", {
        accountNameHint: "記憶済み銀行",
        majorCategory: "外食費",
      }),
      makeMfRaw("2", {
        accountNameHint: "【廃止】旧カード",
        majorCategory: "未分類",
      }),
      makeMfRaw("3", {
        accountNameHint: "新規ネット銀行",
        majorCategory: "ペット費",
      }),
      makeMfRaw("4", {
        accountNameHint: cashAcc.name,
        majorCategory: foodCat.name,
      }),
    ];

    const accDrafts = buildAccountMappingDrafts(events, accounts, savedRules);
    const knownAcc = accDrafts.find((d) => d.sourceKey === "記憶済み銀行");
    const abolishedAcc = accDrafts.find(
      (d) => d.sourceKey === "【廃止】旧カード",
    );
    const newAcc = accDrafts.find((d) => d.sourceKey === "新規ネット銀行");
    const matchedAcc = accDrafts.find((d) => d.sourceKey === cashAcc.name);

    expect(knownAcc?.isKnownRule).toBe(true);
    expect(knownAcc?.action).toBe("merge");
    expect(knownAcc?.targetId).toBe(cashAcc.id);

    expect(abolishedAcc?.isKnownRule).toBe(false);
    expect(abolishedAcc?.action).toBe("unlinked");

    expect(newAcc?.isKnownRule).toBe(false);
    expect(newAcc?.action).toBe("create");
    expect(newAcc?.accountType).toBe("bank");

    expect(matchedAcc?.action).toBe("merge");
    expect(matchedAcc?.targetId).toBe(cashAcc.id);

    const catDrafts = buildCategoryMappingDrafts(
      events,
      categories,
      savedRules,
    );
    const knownCat = catDrafts.find((d) => d.sourceKey === "外食費");
    const uncatCat = catDrafts.find((d) => d.sourceKey === "未分類");
    const newCat = catDrafts.find((d) => d.sourceKey === "ペット費");

    expect(knownCat?.isKnownRule).toBe(true);
    expect(knownCat?.action).toBe("merge");
    expect(knownCat?.targetId).toBe(foodCat.id);
    expect(uncatCat?.action).toBe("uncategorized");
    expect(newCat?.action).toBe("create");
  });

  test("口座なし（accountId: null）に割り当てた明細は現役口座残高を汚さず収支集計には残る", () => {
    const accounts = createDefaultAccounts(NOW);
    const categories = createDefaultCategories();
    const events: RawEvent[] = [
      makeMfRaw("1", {
        occurredDate: "2026-12-05",
        amount: -2500,
        accountNameHint: "【廃止】旧カード",
        majorCategory: "食費",
      }),
    ];

    const mapped = applyMappingsToRawEvents(
      events,
      new Map([["【廃止】旧カード", null]]),
      new Map([["expense:食費", categories[0].id]]),
      accounts[0].id,
    );

    expect(mapped[0].accountId).toBeNull();

    const preview = previewRawEventImport(mapped, [], [], {
      accounts,
      categories,
      defaultAccountId: accounts[0].id,
      now: NOW,
    });
    expect(preview.transactionsToCreate).toHaveLength(1);
    const tx = preview.transactionsToCreate[0];
    expect(tx.accountId).toBeNull();

    const balances = calculateAllAccountBalances(accounts, [tx]);
    // 現役口座残高は一切変動しない
    for (const bal of balances) {
      expect(bal.currentBalance).toBe(bal.initialBalance);
    }

    // 月次収支サマリーには支出として正しく計上される
    const summary = calculateMonthlySummary([tx], "2026-12");
    expect(summary.expenseTotal).toBe(2500);
  });
});
