/**
 * 家計簿台帳の状態管理（Svelte 5 Runes）
 *
 * Dexie.js（`src/core/db.ts`）と残高集計エンジン（`src/core/balanceEngine.ts`）を連携させ、
 * 口座・カテゴリ・取引・残高・月次サマリを一元的に提供する。
 */

import {
  calculateAllAccountBalances,
  calculateCategoryExpenses,
  calculateMonthlySummary,
  calculateTotalAssets,
} from "../core/balanceEngine";
import { db, initializeDatabase } from "../core/db";
import type {
  Account,
  AccountBalanceSummary,
  Budget,
  Category,
  CategoryExpenseSummary,
  MonthlySummary,
  RawEvent,
  Transaction,
  TransactionType,
} from "../core/types";

/** 手動取引登録の入力パラメータ */
export interface AddManualTransactionInput {
  date: string;
  type: TransactionType;
  amount: number;
  accountId: string;
  toAccountId?: string;
  categoryId?: string;
  payee: string;
  description: string;
}

/** 現在のローカル年月（`YYYY-MM`）を取得する */
function getCurrentYearMonth(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/** 取引を日付降順・作成日時降順でソートする比較関数 */
function compareTransactionsDesc(a: Transaction, b: Transaction): number {
  const dateDiff = b.date.localeCompare(a.date);
  if (dateDiff !== 0) {
    return dateDiff;
  }
  return b.createdAt.localeCompare(a.createdAt);
}

/** 家計簿データのリアクティブ状態クラス */
class LedgerState {
  accounts = $state<Account[]>([]);
  categories = $state<Category[]>([]);
  transactions = $state<Transaction[]>([]);
  budgets = $state<Budget[]>([]);
  selectedYearMonth = $state<string>(getCurrentYearMonth());
  initialized = $state<boolean>(false);
  isLoading = $state<boolean>(false);
  errorMessage = $state<string | null>(null);

  /** アーカイブされていない有効口座一覧（表示順） */
  readonly activeAccounts = $derived<Account[]>(
    this.accounts
      .filter((account) => !account.archived)
      .sort((a, b) => a.sortOrder - b.sortOrder),
  );

  /** 有効な支出カテゴリ一覧 */
  readonly expenseCategories = $derived<Category[]>(
    this.categories
      .filter((category) => !category.archived && category.kind === "expense")
      .sort((a, b) => a.sortOrder - b.sortOrder),
  );

  /** 有効な収入カテゴリ一覧 */
  readonly incomeCategories = $derived<Category[]>(
    this.categories
      .filter((category) => !category.archived && category.kind === "income")
      .sort((a, b) => a.sortOrder - b.sortOrder),
  );

  /** 全口座の現在残高サマリ */
  readonly accountBalances = $derived<AccountBalanceSummary[]>(
    calculateAllAccountBalances(this.activeAccounts, this.transactions),
  );

  /** 有効口座の総資産額 */
  readonly totalAssets = $derived<number>(
    calculateTotalAssets(this.accountBalances, false),
  );

  /** 選択中の対象月の収支サマリ */
  readonly currentMonthSummary = $derived<MonthlySummary>(
    calculateMonthlySummary(this.transactions, this.selectedYearMonth),
  );

  /** 選択中の対象月のカテゴリ別支出集計 */
  readonly currentMonthCategoryExpenses = $derived<CategoryExpenseSummary[]>(
    calculateCategoryExpenses(
      this.transactions,
      this.categories,
      this.selectedYearMonth,
    ),
  );

  /** 新しい順に並んだ全取引一覧 */
  readonly sortedTransactions = $derived<Transaction[]>(
    [...this.transactions].sort(compareTransactionsDesc),
  );

  /**
   * データベースを初期化し、全マスター・取引データを読み込む
   */
  async init(): Promise<void> {
    if (this.initialized || this.isLoading) {
      return;
    }
    this.isLoading = true;
    this.errorMessage = null;
    try {
      await initializeDatabase();
      await this.loadAllTables();
      this.initialized = true;
    } catch (err) {
      this.errorMessage =
        err instanceof Error ? err.message : "データの読み込みに失敗しました。";
    } finally {
      this.isLoading = false;
    }
  }

  /** Dexie から最新の全テーブルを再読込する */
  async refresh(): Promise<void> {
    this.isLoading = true;
    this.errorMessage = null;
    try {
      await this.loadAllTables();
    } catch (err) {
      this.errorMessage =
        err instanceof Error ? err.message : "データの再読込に失敗しました。";
    } finally {
      this.isLoading = false;
    }
  }

  /**
   * 手動入力の取引を 2 層データモデル（`RawEvent` + `Transaction`）として永続化する
   */
  async addManualTransaction(
    input: AddManualTransactionInput,
  ): Promise<Transaction> {
    const now = new Date().toISOString();
    const txId = crypto.randomUUID();
    const rawEventId = crypto.randomUUID();
    const normalizedAmount = Math.abs(input.amount);
    const trimmedPayee = input.payee.trim();
    const trimmedDescription = input.description.trim();

    const rawEvent: RawEvent = {
      id: rawEventId,
      source: "manual",
      importedAt: now,
      occurredDate: input.date,
      amount: input.type === "expense" ? -normalizedAmount : normalizedAmount,
      description: trimmedDescription,
      payee: trimmedPayee || undefined,
      accountId: input.accountId,
      payload: {
        type: input.type,
        toAccountId: input.toAccountId,
        categoryId: input.categoryId,
      },
    };

    const transaction: Transaction = {
      id: txId,
      date: input.date,
      type: input.type,
      amount: normalizedAmount,
      accountId: input.accountId,
      toAccountId: input.type === "transfer" ? input.toAccountId : undefined,
      categoryId: input.type === "transfer" ? undefined : input.categoryId,
      payee: trimmedPayee,
      description: trimmedDescription,
      rawEventIds: [rawEventId],
      createdAt: now,
      updatedAt: now,
    };

    await db.transaction("rw", [db.rawEvents, db.transactions], async () => {
      await db.rawEvents.add(rawEvent);
      await db.transactions.add(transaction);
    });

    this.transactions = [transaction, ...this.transactions];
    return transaction;
  }

  /** 指定 ID の取引を削除する */
  async deleteTransaction(transactionId: string): Promise<void> {
    await db.transactions.delete(transactionId);
    this.transactions = this.transactions.filter(
      (tx) => tx.id !== transactionId,
    );
  }

  /** 口座 ID から表示名を取得する */
  getAccountName(accountId?: string): string {
    if (!accountId) {
      return "未設定";
    }
    return (
      this.accounts.find((account) => account.id === accountId)?.name ?? "不明"
    );
  }

  /** カテゴリ ID から表示名を取得する */
  getCategoryName(categoryId?: string): string {
    if (!categoryId) {
      return "未分類";
    }
    return (
      this.categories.find((category) => category.id === categoryId)?.name ??
      "未分類"
    );
  }

  private async loadAllTables(): Promise<void> {
    const [accounts, categories, transactions, budgets] = await Promise.all([
      db.accounts.orderBy("sortOrder").toArray(),
      db.categories.orderBy("sortOrder").toArray(),
      db.transactions.toArray(),
      db.budgets.toArray(),
    ]);
    this.accounts = accounts;
    this.categories = categories;
    this.transactions = transactions;
    this.budgets = budgets;
  }
}

/** アプリ全体で共有する家計簿台帳状態インスタンス */
export const ledgerState = new LedgerState();
