import { describe, expect, test } from "bun:test";
import {
  buildFormulaVariables,
  calculateAccountBalance,
  calculateAllAccountBalances,
  calculateAllBudgetProgresses,
  calculateBudgetProgress,
  calculateCategoryExpenses,
  calculateDailyCashflows,
  calculateMonthlySummary,
  calculateSpendableBalance,
  calculateTotalAssets,
  filterTransactionsByMonth,
} from "../src/core/balance.ts";
import { createDefaultAccountCategories } from "../src/core/db.ts";
import type {
  Account,
  Budget,
  Category,
  Transaction,
} from "../src/core/types.ts";
import {
  DEFAULT_ACCOUNT_CATEGORY_IDS,
  UNCATEGORIZED_CATEGORY_ID,
} from "../src/core/types.ts";

const NOW = "2026-04-01T00:00:00.000Z";
const sampleAccountCategories = createDefaultAccountCategories();

const sampleAccounts: Account[] = [
  {
    id: "acc-cash",
    name: "現金",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
    initialBalance: 10_000,
    linkedAccountId: null,
    linkBehavior: "none",
    sortOrder: 0,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "acc-bank",
    name: "メイン銀行",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
    initialBalance: 200_000,
    linkedAccountId: null,
    linkBehavior: "none",
    sortOrder: 1,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "acc-emoney",
    name: "電子マネー",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.emoney,
    initialBalance: 3_000,
    linkedAccountId: null,
    linkBehavior: "none",
    sortOrder: 2,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "acc-old",
    name: "解約済み口座",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
    initialBalance: 50_000,
    linkedAccountId: null,
    linkBehavior: "none",
    sortOrder: 3,
    archived: true,
    createdAt: NOW,
    updatedAt: NOW,
  },
];

const sampleCategories: Category[] = [
  {
    id: "cat-food",
    name: "食費",
    kind: "expense",
    color: "#e57373",
    icon: "restaurant",
    sortOrder: 0,
    archived: false,
  },
  {
    id: "cat-transport",
    name: "交通費",
    kind: "expense",
    color: "#64b5f6",
    icon: "train",
    sortOrder: 1,
    archived: false,
  },
  {
    id: "cat-salary",
    name: "給与",
    kind: "income",
    color: "#4caf50",
    icon: "work",
    sortOrder: 100,
    archived: false,
  },
];

const sampleTransactions: Transaction[] = [
  {
    id: "tx-1",
    date: "2026-04-01",
    type: "income",
    amount: 250_000,
    accountId: "acc-bank",
    categoryId: "cat-salary",
    payee: "勤務先",
    description: "4月分給与",
    rawEventIds: ["raw-1"],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "tx-2",
    date: "2026-04-02",
    type: "transfer",
    amount: 30_000,
    accountId: "acc-bank",
    toAccountId: "acc-cash",
    payee: "ATM出金",
    description: "生活費引き出し",
    rawEventIds: ["raw-2"],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "tx-3",
    date: "2026-04-03",
    type: "transfer",
    amount: 5_000,
    accountId: "acc-cash",
    toAccountId: "acc-emoney",
    payee: "ICチャージ",
    description: "チャージ",
    rawEventIds: ["raw-3"],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "tx-4",
    date: "2026-04-04",
    type: "expense",
    amount: 12_000,
    accountId: "acc-cash",
    categoryId: "cat-food",
    payee: "スーパー",
    description: "食材購入",
    rawEventIds: ["raw-4"],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "tx-5",
    date: "2026-04-05",
    type: "expense",
    amount: 2_000,
    accountId: "acc-emoney",
    categoryId: "cat-transport",
    payee: "JR",
    description: "電車代",
    rawEventIds: ["raw-5"],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "tx-6",
    date: "2026-04-06",
    type: "expense",
    amount: 6_000,
    accountId: "acc-cash",
    payee: "雑貨店",
    description: "未分類メモ",
    rawEventIds: ["raw-6"],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "tx-7",
    date: "2026-03-31",
    type: "expense",
    amount: 8_000,
    accountId: "acc-bank",
    categoryId: "cat-food",
    payee: "先月スーパー",
    description: "先月の買い物",
    rawEventIds: ["raw-7"],
    createdAt: NOW,
    updatedAt: NOW,
  },
];

describe("balanceEngine: 口座残高算出", () => {
  test("取引が空の場合は初期残高がそのまま現在残高になる", () => {
    const result = calculateAccountBalance(sampleAccounts[0]!, []);
    expect(result.currentBalance).toBe(10_000);
    expect(result.incomeTotal).toBe(0);
    expect(result.expenseTotal).toBe(0);
    expect(result.transferInTotal).toBe(0);
    expect(result.transferOutTotal).toBe(0);
  });

  test("収入・支出・口座間振替（流入/流出）を正しく合算する", () => {
    const balances = calculateAllAccountBalances(
      sampleAccounts,
      sampleTransactions,
    );
    const cash = balances.find((b) => b.accountId === "acc-cash");
    const bank = balances.find((b) => b.accountId === "acc-bank");
    const emoney = balances.find((b) => b.accountId === "acc-emoney");

    // 現金: 初期10,000 + 振替入30,000 - 振替出5,000 - 支出(12,000+6,000) = 17,000
    expect(cash?.currentBalance).toBe(17_000);
    expect(cash?.transferInTotal).toBe(30_000);
    expect(cash?.transferOutTotal).toBe(5_000);
    expect(cash?.expenseTotal).toBe(18_000);

    // 銀行: 初期200,000 + 収入250,000 - 振替出30,000 - 支出8,000 = 412,000
    expect(bank?.currentBalance).toBe(412_000);

    // 電子マネー: 初期3,000 + 振替入5,000 - 支出2,000 = 6,000
    expect(emoney?.currentBalance).toBe(6_000);
  });

  test("口座間振替は総資産を変化させず、アーカイブ口座の除外オプションが効く", () => {
    const balances = calculateAllAccountBalances(
      sampleAccounts,
      sampleTransactions,
    );
    // 有効口座のみ: 17,000 + 412,000 + 6,000 = 435,000
    // 検算: 初期(213,000) + 総収入(250,000) - 総支出(28,000) = 435,000
    expect(calculateTotalAssets(balances)).toBe(435_000);
    // アーカイブ含む: 435,000 + 50,000 = 485,000
    expect(calculateTotalAssets(balances, true)).toBe(485_000);
  });

  test("同一口座への自己振替でも残高が不変である", () => {
    const selfTransfer: Transaction = {
      id: "tx-self",
      date: "2026-04-10",
      type: "transfer",
      amount: 10_000,
      accountId: "acc-cash",
      toAccountId: "acc-cash",
      payee: "",
      description: "自己振替",
      rawEventIds: [],
      createdAt: NOW,
      updatedAt: NOW,
    };
    const result = calculateAccountBalance(sampleAccounts[0]!, [selfTransfer]);
    expect(result.currentBalance).toBe(10_000);
    expect(result.transferInTotal).toBe(10_000);
    expect(result.transferOutTotal).toBe(10_000);
  });
});

describe("balanceEngine: 月次フィルタと収支サマリ", () => {
  test("指定年月の取引だけを正確に抽出する", () => {
    const april = filterTransactionsByMonth(sampleTransactions, "2026-04");
    const march = filterTransactionsByMonth(sampleTransactions, "2026-03");
    const may = filterTransactionsByMonth(sampleTransactions, "2026-05");

    expect(april.length).toBe(6);
    expect(march.length).toBe(1);
    expect(may.length).toBe(0);
  });

  test("月次収支サマリで振替を収支に混入させない", () => {
    const summary = calculateMonthlySummary(sampleTransactions, "2026-04");
    expect(summary.yearMonth).toBe("2026-04");
    expect(summary.incomeTotal).toBe(250_000);
    expect(summary.expenseTotal).toBe(20_000);
    expect(summary.netAmount).toBe(230_000);
    expect(summary.transferTotal).toBe(35_000);
    expect(summary.transactionCount).toBe(6);
  });
});

describe("balanceEngine: カテゴリ別支出集計", () => {
  test("指定月のカテゴリ別支出を降順集計し、未分類も漏れなく集計する", () => {
    const expenses = calculateCategoryExpenses(
      sampleTransactions,
      sampleCategories,
      "2026-04",
    );

    expect(expenses.length).toBe(3);
    // 4月支出合計: 12,000 (食費) + 6,000 (未分類) + 2,000 (交通費) = 20,000
    expect(expenses[0]?.categoryId).toBe("cat-food");
    expect(expenses[0]?.amount).toBe(12_000);
    expect(expenses[0]?.percentage).toBe(60);

    expect(expenses[1]?.categoryId).toBe(UNCATEGORIZED_CATEGORY_ID);
    expect(expenses[1]?.categoryName).toBe("未分類");
    expect(expenses[1]?.amount).toBe(6_000);
    expect(expenses[1]?.percentage).toBe(30);

    expect(expenses[2]?.categoryId).toBe("cat-transport");
    expect(expenses[2]?.amount).toBe(2_000);
    expect(expenses[2]?.percentage).toBe(10);
  });

  test("年月未指定時は全期間の支出を集計する", () => {
    const allExpenses = calculateCategoryExpenses(
      sampleTransactions,
      sampleCategories,
    );
    const food = allExpenses.find((c) => c.categoryId === "cat-food");
    expect(food?.amount).toBe(20_000);
    expect(food?.transactionCount).toBe(2);
  });
});

describe("balanceEngine: 予算消化率算出", () => {
  test("カテゴリ別予算・全体予算・予算超過を正しく算出する", () => {
    const foodBudget: Budget = {
      id: "b-food",
      categoryId: "cat-food",
      yearMonth: "2026-04",
      limitAmount: 10_000,
    };
    const overallBudget: Budget = {
      id: "b-all",
      limitAmount: 50_000,
    };

    const foodProgress = calculateBudgetProgress(
      foodBudget,
      sampleTransactions,
    );
    expect(foodProgress.spentAmount).toBe(12_000);
    expect(foodProgress.remainingAmount).toBe(-2_000);
    expect(foodProgress.usageRate).toBe(1.2);
    expect(foodProgress.usagePercent).toBe(120);
    expect(foodProgress.isOverBudget).toBe(true);

    const overallProgress = calculateBudgetProgress(
      overallBudget,
      sampleTransactions,
      "2026-04",
    );
    expect(overallProgress.spentAmount).toBe(20_000);
    expect(overallProgress.remainingAmount).toBe(30_000);
    expect(overallProgress.usagePercent).toBe(40);
    expect(overallProgress.isOverBudget).toBe(false);
  });

  test("上限 0 円の予算でもゼロ除算にならず、対象月の予算一覧だけを返す", () => {
    const budgets: Budget[] = [
      { id: "b-zero", categoryId: "cat-transport", limitAmount: 0 },
      {
        id: "b-march",
        categoryId: "cat-food",
        yearMonth: "2026-03",
        limitAmount: 15_000,
      },
      {
        id: "b-april",
        categoryId: "cat-food",
        yearMonth: "2026-04",
        limitAmount: 30_000,
      },
    ];

    const progresses = calculateAllBudgetProgresses(
      budgets,
      sampleTransactions,
      "2026-04",
    );
    expect(progresses.length).toBe(2);

    const zeroBudget = progresses.find((p) => p.budgetId === "b-zero");
    expect(zeroBudget?.usageRate).toBe(0);
    expect(zeroBudget?.usagePercent).toBe(0);
    expect(zeroBudget?.isOverBudget).toBe(true);

    const aprilBudget = progresses.find((p) => p.budgetId === "b-april");
    expect(aprilBudget?.spentAmount).toBe(12_000);
    expect(aprilBudget?.usagePercent).toBe(40);
  });
});

describe("balance: 日別収支集計と数式変数マップ構築", () => {
  test("月内の日別収支サマリを日付昇順で算出する", () => {
    const daily = calculateDailyCashflows(sampleTransactions, "2026-04");
    expect(daily.length).toBe(6);
    expect(daily[0]?.date).toBe("2026-04-01");
    expect(daily[0]?.incomeTotal).toBe(250_000);
    expect(daily[0]?.expenseTotal).toBe(0);
    expect(daily[3]?.date).toBe("2026-04-04");
    expect(daily[3]?.expenseTotal).toBe(12_000);
  });

  test("数式ウィジェット向けの変数マップに総残高・使える残高・口座別残高・当月収支・カテゴリ支出が正しく登録される", () => {
    const lockedAccount: Account = {
      id: "acc-locked",
      name: "定期貯金",
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.lockedSavings,
      initialBalance: 100_000,
      linkedAccountId: null,
      linkBehavior: "none",
      sortOrder: 4,
      archived: false,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const passthroughAccount: Account = {
      id: "acc-pass",
      name: "デビット通過枠",
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.passthrough,
      initialBalance: 50_000,
      linkedAccountId: "acc-bank",
      linkBehavior: "merge_detail",
      sortOrder: 5,
      archived: false,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const extendedAccounts = [
      ...sampleAccounts,
      lockedAccount,
      passthroughAccount,
    ];
    const balances = calculateAllAccountBalances(
      extendedAccounts,
      sampleTransactions,
      sampleAccountCategories,
    );
    // 通過枠は総資産・使える残高から除外、ロック貯蓄は総資産に含み使える残高から除外
    expect(calculateTotalAssets(balances, false)).toBe(535_000);
    expect(calculateSpendableBalance(balances, false)).toBe(435_000);

    const vars = buildFormulaVariables(
      extendedAccounts,
      sampleTransactions,
      sampleCategories,
      {
        yearMonth: "2026-04",
        accountCategories: sampleAccountCategories,
      },
    );
    expect(vars.get("総残高")).toBe(535_000);
    expect(vars.get("total_assets")).toBe(535_000);
    expect(vars.get("使える残高")).toBe(435_000);
    expect(vars.get("spendable_balance")).toBe(435_000);
    expect(vars.get("残高_メイン銀行")).toBe(412_000);
    expect(vars.get("残高_定期貯金")).toBe(100_000);
    expect(vars.has("残高_デビット通過枠")).toBe(false);
    expect(vars.get("今月の収入")).toBe(250_000);
    expect(vars.get("今月の支出")).toBe(20_000);
    expect(vars.get("食費")).toBe(12_000);
    expect(vars.get("交通費")).toBe(2_000);
  });
});
