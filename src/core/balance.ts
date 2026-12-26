/**
 * 残高・月次収支・日別収支・カテゴリ別支出・予算消化率の純粋集計エンジン
 *
 * Svelte や IndexedDB に一切依存しない純粋関数群として実装する。
 */

import type {
  Account,
  AccountBalanceSummary,
  AccountCategory,
  Budget,
  BudgetProgress,
  Category,
  CategoryExpenseSummary,
  DailyCashflowSummary,
  MonthlySummary,
  Transaction,
} from "./types";
import { UNCATEGORIZED_CATEGORY_ID } from "./types";

/**
 * 親子カテゴリ構造を考慮した表示用ラベル（例: `食費 / 外食` または `給与`）を生成する
 */
export function formatCategoryDisplayName(
  category: Category | undefined,
  categoriesById?: ReadonlyMap<string, Category>,
): string {
  if (!category) {
    return "未分類";
  }
  if (category.parentId && categoriesById) {
    const parent = categoriesById.get(category.parentId);
    if (parent && parent.id !== category.id) {
      return `${parent.name} / ${category.name}`;
    }
  }
  return category.name;
}

/**
 * 変数識別子として安全な名前へ正規化する（数式パーサーおよび挿入チップ共通）
 */
export function normalizeFormulaIdentifierKey(raw: string): string {
  return raw
    .trim()
    .replace(/[\s・\-/／()（）【】[\]「」『』.,:：]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * 指定口座の現在残高および収支・振替内訳を算出する
 */
export function calculateAccountBalance(
  account: Account,
  transactions: readonly Transaction[],
  accountCategoriesById?: ReadonlyMap<string, AccountCategory>,
): AccountBalanceSummary {
  let incomeTotal = 0;
  let expenseTotal = 0;
  let transferInTotal = 0;
  let transferOutTotal = 0;

  for (const tx of transactions) {
    const amount = Math.abs(tx.amount);
    if (tx.type === "income") {
      if (tx.accountId === account.id) {
        incomeTotal += amount;
      }
    } else if (tx.type === "expense") {
      if (tx.accountId === account.id) {
        expenseTotal += amount;
      }
    } else if (tx.type === "transfer") {
      if (tx.accountId === account.id) {
        transferOutTotal += amount;
      }
      if (tx.toAccountId === account.id) {
        transferInTotal += amount;
      }
    }
  }

  const currentBalance =
    account.initialBalance +
    incomeTotal -
    expenseTotal +
    transferInTotal -
    transferOutTotal;

  const accountCategory = accountCategoriesById?.get(account.categoryId);

  return {
    accountId: account.id,
    accountName: account.name,
    categoryId: account.categoryId,
    categoryName: accountCategory?.name ?? "未設定",
    showBalance: accountCategory ? accountCategory.showBalance : true,
    includeInTotalAssets: accountCategory
      ? accountCategory.includeInTotalAssets
      : true,
    includeInSpendable: accountCategory
      ? accountCategory.includeInSpendable
      : true,
    archived: account.archived,
    initialBalance: account.initialBalance,
    incomeTotal,
    expenseTotal,
    transferInTotal,
    transferOutTotal,
    currentBalance,
  };
}

/**
 * 全口座の現在残高サマリを一括算出する
 */
export function calculateAllAccountBalances(
  accounts: readonly Account[],
  transactions: readonly Transaction[],
  accountCategories?: readonly AccountCategory[],
): AccountBalanceSummary[] {
  const catMap = accountCategories
    ? new Map(accountCategories.map((cat) => [cat.id, cat]))
    : undefined;
  return accounts.map((account) =>
    calculateAccountBalance(account, transactions, catMap),
  );
}

/**
 * 口座残高サマリ一覧から総資産額（`includeInTotalAssets === true`）を算出する
 *
 * 既定ではアーカイブ済み口座を除外する。
 */
export function calculateTotalAssets(
  balances: readonly AccountBalanceSummary[],
  includeArchived: boolean = false,
): number {
  let total = 0;
  for (const summary of balances) {
    if (!includeArchived && summary.archived) {
      continue;
    }
    if (!summary.includeInTotalAssets) {
      continue;
    }
    total += summary.currentBalance;
  }
  return total;
}

/**
 * 口座残高サマリ一覧から「使える残高」（`includeInSpendable === true`）を算出する
 *
 * ロック貯金やデビット通過枠・アーカイブ済み口座を除外した流動資産合計を返す。
 */
export function calculateSpendableBalance(
  balances: readonly AccountBalanceSummary[],
  includeArchived: boolean = false,
): number {
  let total = 0;
  for (const summary of balances) {
    if (!includeArchived && summary.archived) {
      continue;
    }
    if (!summary.includeInSpendable) {
      continue;
    }
    total += summary.currentBalance;
  }
  return total;
}

/**
 * 指定年月（`YYYY-MM`）に該当する取引のみを抽出する
 */
export function filterTransactionsByMonth(
  transactions: readonly Transaction[],
  yearMonth: string,
): Transaction[] {
  const prefix = `${yearMonth}-`;
  return transactions.filter((tx) => tx.date.startsWith(prefix));
}

/**
 * 指定年月（`YYYY-MM`）の月次収支サマリを算出する
 *
 * 口座間振替は総収入・総支出には計上せず、`transferTotal` に分離集計する。
 */
export function calculateMonthlySummary(
  transactions: readonly Transaction[],
  yearMonth: string,
): MonthlySummary {
  const monthlyTransactions = filterTransactionsByMonth(
    transactions,
    yearMonth,
  );
  let incomeTotal = 0;
  let expenseTotal = 0;
  let transferTotal = 0;

  for (const tx of monthlyTransactions) {
    if (tx.excludeFromSummary) {
      continue;
    }
    const amount = Math.abs(tx.amount);
    if (tx.type === "income") {
      incomeTotal += amount;
    } else if (tx.type === "expense") {
      expenseTotal += amount;
    } else if (tx.type === "transfer") {
      transferTotal += amount;
    }
  }

  return {
    yearMonth,
    incomeTotal,
    expenseTotal,
    netAmount: incomeTotal - expenseTotal,
    transferTotal,
    transactionCount: monthlyTransactions.length,
  };
}

/**
 * 指定年月（`YYYY-MM`）における日別収支サマリを日付昇順で算出する
 */
export function calculateDailyCashflows(
  transactions: readonly Transaction[],
  yearMonth: string,
): DailyCashflowSummary[] {
  const monthly = filterTransactionsByMonth(transactions, yearMonth);
  const bucketMap = new Map<
    string,
    { incomeTotal: number; expenseTotal: number; transactionCount: number }
  >();

  for (const tx of monthly) {
    if (tx.excludeFromSummary) {
      continue;
    }
    const current = bucketMap.get(tx.date) ?? {
      incomeTotal: 0,
      expenseTotal: 0,
      transactionCount: 0,
    };
    const amount = Math.abs(tx.amount);
    if (tx.type === "income") {
      current.incomeTotal += amount;
    } else if (tx.type === "expense") {
      current.expenseTotal += amount;
    }
    current.transactionCount += 1;
    bucketMap.set(tx.date, current);
  }

  const results: DailyCashflowSummary[] = [];
  for (const [date, stats] of bucketMap.entries()) {
    results.push({
      date,
      incomeTotal: stats.incomeTotal,
      expenseTotal: stats.expenseTotal,
      netAmount: stats.incomeTotal - stats.expenseTotal,
      transactionCount: stats.transactionCount,
    });
  }

  results.sort((a, b) => a.date.localeCompare(b.date));
  return results;
}

/**
 * カテゴリ別の支出合計と構成比を算出する（支出額降順）
 *
 * `yearMonth` を指定した場合は対象月の支出のみを集計する。
 * 小カテゴリは `親カテゴリ / 小カテゴリ` の表示名で出力する。
 */
export function calculateCategoryExpenses(
  transactions: readonly Transaction[],
  categories: readonly Category[],
  yearMonth?: string,
): CategoryExpenseSummary[] {
  const targetTransactions = yearMonth
    ? filterTransactionsByMonth(transactions, yearMonth)
    : transactions;

  const categoryMap = new Map<string, Category>();
  for (const category of categories) {
    categoryMap.set(category.id, category);
  }

  const bucketMap = new Map<
    string,
    { amount: number; transactionCount: number }
  >();
  let grandTotal = 0;

  for (const tx of targetTransactions) {
    if (tx.type !== "expense" || tx.excludeFromSummary) {
      continue;
    }
    const amount = Math.abs(tx.amount);
    const key =
      tx.categoryId && categoryMap.has(tx.categoryId)
        ? tx.categoryId
        : UNCATEGORIZED_CATEGORY_ID;

    const current = bucketMap.get(key);
    if (current) {
      current.amount += amount;
      current.transactionCount += 1;
    } else {
      bucketMap.set(key, { amount, transactionCount: 1 });
    }
    grandTotal += amount;
  }

  const summaries: CategoryExpenseSummary[] = [];
  for (const [categoryId, stats] of bucketMap.entries()) {
    const category = categoryMap.get(categoryId);
    const percentage =
      grandTotal > 0 ? Math.round((stats.amount / grandTotal) * 1000) / 10 : 0;

    summaries.push({
      categoryId,
      categoryName: category
        ? formatCategoryDisplayName(category, categoryMap)
        : "未分類",
      color: category?.color ?? "#9e9e9e",
      icon: category?.icon ?? "label",
      amount: stats.amount,
      percentage,
      transactionCount: stats.transactionCount,
    });
  }

  summaries.sort(
    (a, b) => b.amount - a.amount || a.categoryId.localeCompare(b.categoryId),
  );
  return summaries;
}

/**
 * 単一の予算設定に対する消化状況を算出する
 *
 * 親カテゴリに予算が設定されている場合は、配下の小カテゴリの支出も合算する。
 */
export function calculateBudgetProgress(
  budget: Budget,
  transactions: readonly Transaction[],
  targetYearMonth?: string,
  categories?: readonly Category[],
): BudgetProgress {
  const effectiveYearMonth = budget.yearMonth ?? targetYearMonth;
  const scopedTransactions = effectiveYearMonth
    ? filterTransactionsByMonth(transactions, effectiveYearMonth)
    : transactions;

  let matchedCategoryIds: Set<string> | null = null;
  if (budget.categoryId) {
    matchedCategoryIds = new Set([budget.categoryId]);
    if (categories) {
      for (const cat of categories) {
        if (cat.parentId === budget.categoryId) {
          matchedCategoryIds.add(cat.id);
        }
      }
    }
  }

  let spentAmount = 0;
  for (const tx of scopedTransactions) {
    if (tx.type !== "expense" || tx.excludeFromSummary) {
      continue;
    }
    if (
      matchedCategoryIds &&
      (!tx.categoryId || !matchedCategoryIds.has(tx.categoryId))
    ) {
      continue;
    }
    spentAmount += Math.abs(tx.amount);
  }

  const limitAmount = Math.max(0, budget.limitAmount);
  const remainingAmount = limitAmount - spentAmount;
  const usageRate = limitAmount > 0 ? spentAmount / limitAmount : 0;
  const usagePercent = Math.round(usageRate * 1000) / 10;

  return {
    budgetId: budget.id,
    categoryId: budget.categoryId,
    yearMonth: effectiveYearMonth,
    limitAmount,
    spentAmount,
    remainingAmount,
    usageRate,
    usagePercent,
    isOverBudget: spentAmount > limitAmount,
  };
}

/**
 * 指定年月に適用される全予算の消化状況を一括算出する
 */
export function calculateAllBudgetProgresses(
  budgets: readonly Budget[],
  transactions: readonly Transaction[],
  targetYearMonth: string,
  categories?: readonly Category[],
): BudgetProgress[] {
  return budgets
    .filter(
      (budget) => !budget.yearMonth || budget.yearMonth === targetYearMonth,
    )
    .map((budget) =>
      calculateBudgetProgress(
        budget,
        transactions,
        targetYearMonth,
        categories,
      ),
    );
}

/** `buildFormulaVariables` の集計対象月・口座カテゴリ指定オプション */
export interface BuildFormulaVariablesOptions {
  readonly yearMonth: string;
  readonly accountCategories?: readonly AccountCategory[];
}

function setMonthlyCategoryVarAliases(
  vars: Map<string, number>,
  key: string,
  amount: number,
): void {
  vars.set(key, amount);
  vars.set(`今月使った${key}`, amount);
  vars.set(`今月の${key}`, amount);
}

function buildCategoryExpenseMaps(
  categories: readonly Category[],
  categoryExpenses: readonly CategoryExpenseSummary[],
): {
  directExpenseByCategoryId: Map<string, number>;
  rolledUpExpenseByCategoryId: Map<string, number>;
} {
  const directExpenseByCategoryId = new Map<string, number>();
  for (const item of categoryExpenses) {
    directExpenseByCategoryId.set(item.categoryId, item.amount);
  }
  const rolledUpExpenseByCategoryId = new Map<string, number>(
    directExpenseByCategoryId,
  );
  for (const cat of categories) {
    if (!cat.parentId) continue;
    const childAmount = directExpenseByCategoryId.get(cat.id) ?? 0;
    if (childAmount > 0) {
      rolledUpExpenseByCategoryId.set(
        cat.parentId,
        (rolledUpExpenseByCategoryId.get(cat.parentId) ?? 0) + childAmount,
      );
    }
  }
  return { directExpenseByCategoryId, rolledUpExpenseByCategoryId };
}

function registerCategoryExpenseVariables(
  vars: Map<string, number>,
  categories: readonly Category[],
  categoryExpenses: readonly CategoryExpenseSummary[],
): void {
  const categoriesById = new Map(categories.map((c) => [c.id, c]));
  const { directExpenseByCategoryId, rolledUpExpenseByCategoryId } =
    buildCategoryExpenseMaps(categories, categoryExpenses);

  for (const category of categories) {
    if (category.archived || category.kind !== "expense") {
      continue;
    }
    if (!category.parentId) {
      const safeName = normalizeFormulaIdentifierKey(category.name);
      if (safeName) {
        setMonthlyCategoryVarAliases(
          vars,
          safeName,
          rolledUpExpenseByCategoryId.get(category.id) ?? 0,
        );
      }
      continue;
    }

    const parent = categoriesById.get(category.parentId);
    const amount = directExpenseByCategoryId.get(category.id) ?? 0;
    const childKey = normalizeFormulaIdentifierKey(category.name);
    const parentKey = parent ? normalizeFormulaIdentifierKey(parent.name) : "";
    if (parentKey && childKey) {
      setMonthlyCategoryVarAliases(vars, `${parentKey}_${childKey}`, amount);
    }
    if (childKey && !vars.has(childKey)) {
      setMonthlyCategoryVarAliases(vars, childKey, amount);
    }
  }
}

/**
 * 数式パーサー（`formulaParser.ts`）へ渡す安全な集計変数マップを構築する
 *
 * - `使える残高` / `流動残高` / `spendable_balance`
 * - `総残高` / `総資産` / `total_assets`
 * - 表示対象口座ごとの `残高_<正規化口座名>`（ロック貯金も含み、`showBalance: false` の通過枠は除外）
 * - 親カテゴリ（配下小カテゴリ合算）および小カテゴリ（`親_子`・単体名）の当月支出
 */
export function buildFormulaVariables(
  accounts: readonly Account[],
  transactions: readonly Transaction[],
  categories: readonly Category[],
  yearMonthOrOptions: string | BuildFormulaVariablesOptions,
): Map<string, number> {
  const yearMonth =
    typeof yearMonthOrOptions === "string"
      ? yearMonthOrOptions
      : yearMonthOrOptions.yearMonth;
  const accountCategories =
    typeof yearMonthOrOptions === "string"
      ? undefined
      : yearMonthOrOptions.accountCategories;

  const balances = calculateAllAccountBalances(
    accounts,
    transactions,
    accountCategories,
  );
  const totalAssets = calculateTotalAssets(balances, false);
  const spendableBalance = calculateSpendableBalance(balances, false);
  const monthly = calculateMonthlySummary(transactions, yearMonth);
  const categoryExpenses = calculateCategoryExpenses(
    transactions,
    categories,
    yearMonth,
  );
  const activeAccountsCount = accounts.filter((a) => !a.archived).length;

  const vars = new Map<string, number>();

  vars.set("使える残高", spendableBalance);
  vars.set("流動残高", spendableBalance);
  vars.set("spendable_balance", spendableBalance);

  vars.set("総残高", totalAssets);
  vars.set("総資産", totalAssets);
  vars.set("total_assets", totalAssets);
  vars.set("total_balance", totalAssets);

  vars.set("今月の収入", monthly.incomeTotal);
  vars.set("当月収入", monthly.incomeTotal);
  vars.set("月間収入", monthly.incomeTotal);
  vars.set("monthly_income", monthly.incomeTotal);

  vars.set("今月の支出", monthly.expenseTotal);
  vars.set("当月支出", monthly.expenseTotal);
  vars.set("月間支出", monthly.expenseTotal);
  vars.set("monthly_expense", monthly.expenseTotal);

  vars.set("今月の収支", monthly.netAmount);
  vars.set("当月収支", monthly.netAmount);
  vars.set("monthly_net", monthly.netAmount);

  vars.set("今月の振替", monthly.transferTotal);
  vars.set("monthly_transfer", monthly.transferTotal);

  vars.set("取引件数", monthly.transactionCount);
  vars.set("transaction_count", monthly.transactionCount);

  vars.set("口座数", activeAccountsCount);
  vars.set("account_count", activeAccountsCount);

  registerCategoryExpenseVariables(vars, categories, categoryExpenses);

  for (const balance of balances) {
    if (balance.archived || !balance.showBalance) {
      continue;
    }
    const safeName = normalizeFormulaIdentifierKey(balance.accountName);
    if (safeName) {
      vars.set(`残高_${safeName}`, balance.currentBalance);
      if (!vars.has(safeName)) {
        vars.set(safeName, balance.currentBalance);
      }
    }
  }

  return vars;
}
