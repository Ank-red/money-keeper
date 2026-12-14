/**
 * 家計簿台帳の状態管理（Svelte 5 Runes）
 *
 * Dexie.js v2（`src/core/db.ts`）・残高集計エンジン（`src/core/balance.ts`）・
 * 名寄せエンジン（`src/core/reconciler.ts`）・バックアップ（`src/core/backup.ts`）を連携させ、
 * 口座・カテゴリ・取引・生ログ・予算・ウィジェット・カスタムページを一元的に提供する。
 */

import {
  type BackupSummaryCounts,
  exportDatabaseBackup,
  importDatabaseBackup,
} from "../core/backup";
import {
  buildFormulaVariables,
  calculateAllAccountBalances,
  calculateAllBudgetProgresses,
  calculateCategoryExpenses,
  calculateDailyCashflows,
  calculateMonthlySummary,
  calculateSpendableBalance,
  calculateTotalAssets,
  formatCategoryDisplayName,
} from "../core/balance";
import {
  type ConnectorImportSummary,
  type ConnectorResult,
  filterMissingSuggestedAccounts,
  filterMissingSuggestedCategories,
} from "../core/connectorContract";
import {
  db,
  initializeDatabase,
  type MoneyKeeperDatabase,
  upsertBudgetRecord,
} from "../core/db";
import {
  type AccountMappingDraft,
  applyMappingsToRawEvents,
  buildAccountMappingRuleId,
  buildCategoryMappingRuleId,
  type CategoryMappingDraft,
  normalizeMappingKey,
  parseCategoryNameSpec,
  pickCategoryColor,
} from "../core/importMapping";
import {
  type ActiveImportedRawEventKeys,
  collectActiveImportedRawEventKeys,
  type ImportReconcilePreview,
  mergeTransactions,
  previewRawEventImport,
  type ReconcileOptions,
  reconcileTransactions,
  splitTransaction,
} from "../core/reconciler";
import {
  type Account,
  type AccountBalanceSummary,
  type AccountCategory,
  type AccountLinkBehavior,
  type Budget,
  type BudgetProgress,
  type Category,
  type CategoryExpenseSummary,
  type CategoryKind,
  type CustomPage,
  DEFAULT_ACCOUNT_CATEGORY_IDS,
  DEFAULT_HOME_PAGE_SLUG,
  type DailyCashflowSummary,
  type ImportMappingRule,
  type MarkdownWidget,
  type MonthlySummary,
  type RawEvent,
  type Transaction,
  type TransactionType,
} from "../core/types";
import { type SettingsState, settingsState } from "./settingsState.svelte";

/** 手動取引登録・編集の入力パラメータ */
export interface ManualTransactionInput {
  date: string;
  type: TransactionType;
  amount: number;
  accountId: string | null;
  toAccountId?: string | null;
  categoryId?: string;
  payee: string;
  description: string;
}

/** 口座カテゴリ作成・編集の入力パラメータ */
export interface SaveAccountCategoryInput {
  id?: string;
  name: string;
  icon?: string;
  showBalance: boolean;
  includeInTotalAssets: boolean;
  includeInSpendable: boolean;
}

/** 口座作成・編集の入力パラメータ */
export interface SaveAccountInput {
  id?: string;
  name: string;
  categoryId: string;
  initialBalance: number;
  linkedAccountId?: string | null;
  linkBehavior?: AccountLinkBehavior;
  color?: string;
  icon?: string;
  archived?: boolean;
}

/** カテゴリ作成・編集の入力パラメータ */
export interface SaveCategoryInput {
  id?: string;
  name: string;
  kind: CategoryKind;
  parentId?: string | null;
  color: string;
  icon: string;
  archived?: boolean;
}

/** 予算作成・編集の入力パラメータ */
export interface SaveBudgetInput {
  id?: string;
  categoryId?: string;
  yearMonth?: string;
  limitAmount: number;
}

/** カスタムページ作成・編集の入力パラメータ */
export interface SaveCustomPageInput {
  id?: string;
  slug: string;
  title: string;
  icon: string;
  widgets: MarkdownWidget[];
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

/**
 * Svelte `$state` Proxy や生の `Proxy` を再帰的に剥がしプレーン値へ変換する
 */
function unwrapPlainValue(
  value: unknown,
  seen: WeakMap<object, unknown> = new WeakMap(),
): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (value instanceof Uint8Array) {
    return new Uint8Array(value);
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) {
      out.push(unwrapPlainValue(value[i], seen));
    }
    return out;
  }
  const plain: Record<string, unknown> = {};
  seen.set(value, plain);
  for (const key of Object.keys(value)) {
    plain[key] = unwrapPlainValue(
      (value as Record<string, unknown>)[key],
      seen,
    );
  }
  return plain;
}

/**
 * Svelte 5 `$state` Proxy や任意の JS `Proxy` を渡しても `DataCloneError` を起こさず
 * 安全にプレーン値へディープクローンするヘルパー
 */
export function safeDeepClone<T>(value: T): T {
  const snapped = $state.snapshot(value);
  try {
    return structuredClone(snapped) as T;
  } catch {
    return structuredClone(unwrapPlainValue(snapped)) as T;
  }
}

/**
 * 口座一覧の並び替え純粋計算ヘルパー
 *
 * `visibleOnly: true` のときはアーカイブ口座を跨いで実配列上の隣接表示口座と直接入れ替える。
 */
export function reorderAccountList(
  accounts: readonly Account[],
  accountId: string,
  direction: "up" | "down",
  visibleOnly: boolean = false,
  now: string = new Date().toISOString(),
): Account[] | null {
  const sorted = [...accounts].sort((a, b) => a.sortOrder - b.sortOrder);
  const idx = sorted.findIndex((a) => a.id === accountId);
  if (idx < 0) {
    return null;
  }

  let targetIdx = -1;
  if (!visibleOnly) {
    targetIdx = direction === "up" ? idx - 1 : idx + 1;
  } else {
    const step = direction === "up" ? -1 : 1;
    for (
      let cursor = idx + step;
      cursor >= 0 && cursor < sorted.length;
      cursor += step
    ) {
      if (!sorted[cursor].archived) {
        targetIdx = cursor;
        break;
      }
    }
  }

  if (targetIdx < 0 || targetIdx >= sorted.length) {
    return null;
  }

  const next = [...sorted];
  const temp = next[idx];
  next[idx] = next[targetIdx];
  next[targetIdx] = temp;

  return next.map((acc, index) => ({
    ...safeDeepClone(acc),
    sortOrder: index,
    updatedAt: now,
  }));
}

/** LedgerState 生成時のオプショナル依存注入（ユニットテスト差し替え用） */
export interface LedgerStateOptions {
  database?: MoneyKeeperDatabase;
  settings?: SettingsState;
}

/** 家計簿データのリアクティブ状態クラス */
export class LedgerState {
  private readonly database: MoneyKeeperDatabase;
  private readonly settings: SettingsState;

  constructor(options?: LedgerStateOptions) {
    this.database = options?.database ?? db;
    this.settings = options?.settings ?? settingsState;
  }

  accountCategories = $state<AccountCategory[]>([]);
  accounts = $state<Account[]>([]);
  categories = $state<Category[]>([]);
  /** 大量明細への深い Proxy 負荷を排除するため `$state.raw` を採用する */
  rawEvents = $state.raw<RawEvent[]>([]);
  /** 大量明細への深い Proxy 負荷を排除するため `$state.raw` を採用する */
  transactions = $state.raw<Transaction[]>([]);
  budgets = $state<Budget[]>([]);
  customPages = $state<CustomPage[]>([]);
  importMappingRules = $state<ImportMappingRule[]>([]);
  selectedYearMonth = $state<string>(getCurrentYearMonth());
  initialized = $state<boolean>(false);
  isLoading = $state<boolean>(false);
  errorMessage = $state<string | null>(null);

  /** 口座カテゴリ ID -> `AccountCategory` の O(1) 参照マップ */
  readonly accountCategoriesById = $derived<Map<string, AccountCategory>>(
    new Map(this.accountCategories.map((cat) => [cat.id, cat])),
  );

  /** 表示順で並んだ全口座カテゴリ一覧 */
  readonly sortedAccountCategories = $derived<AccountCategory[]>(
    [...this.accountCategories].sort((a, b) => a.sortOrder - b.sortOrder),
  );

  /** 口座 ID -> `Account` の O(1) 参照マップ */
  readonly accountsById = $derived<Map<string, Account>>(
    new Map(this.accounts.map((acc) => [acc.id, acc])),
  );

  /** カテゴリ ID -> `Category` の O(1) 参照マップ */
  readonly categoriesById = $derived<Map<string, Category>>(
    new Map(this.categories.map((cat) => [cat.id, cat])),
  );

  /** 取引 ID -> `Transaction` の O(1) 参照マップ */
  readonly transactionsById = $derived<Map<string, Transaction>>(
    new Map(this.transactions.map((tx) => [tx.id, tx])),
  );

  /** 表示順で並んだ全口座一覧 */
  readonly sortedAccounts = $derived<Account[]>(
    [...this.accounts].sort((a, b) => a.sortOrder - b.sortOrder),
  );

  /** アーカイブされていない有効口座一覧（表示順） */
  readonly activeAccounts = $derived<Account[]>(
    this.sortedAccounts.filter((account) => !account.archived),
  );

  /** 表示順で並んだ全カテゴリ一覧 */
  readonly sortedCategories = $derived<Category[]>(
    [...this.categories].sort((a, b) => a.sortOrder - b.sortOrder),
  );

  /** 有効な支出カテゴリ一覧 */
  readonly expenseCategories = $derived<Category[]>(
    this.sortedCategories.filter(
      (category) => !category.archived && category.kind === "expense",
    ),
  );

  /** 有効な収入カテゴリ一覧 */
  readonly incomeCategories = $derived<Category[]>(
    this.sortedCategories.filter(
      (category) => !category.archived && category.kind === "income",
    ),
  );

  /** 生ログ ID -> `RawEvent` 参照マップ */
  readonly rawEventsById = $derived<Map<string, RawEvent>>(
    new Map(this.rawEvents.map((ev) => [ev.id, ev])),
  );

  /** 有効口座の現在残高サマリ */
  readonly accountBalances = $derived<AccountBalanceSummary[]>(
    calculateAllAccountBalances(
      this.activeAccounts,
      this.transactions,
      this.accountCategories,
    ),
  );

  /** 残高表示オンの有効口座残高サマリ（数式・ウィジェット向け） */
  readonly visibleAccountBalances = $derived<AccountBalanceSummary[]>(
    this.accountBalances.filter((summary) => summary.showBalance),
  );

  /** アーカイブ口座を含む全口座の現在残高サマリ */
  readonly allAccountBalances = $derived<AccountBalanceSummary[]>(
    calculateAllAccountBalances(
      this.sortedAccounts,
      this.transactions,
      this.accountCategories,
    ),
  );

  /** 有効口座の総資産額（`includeInTotalAssets: true` の口座合算） */
  readonly totalAssets = $derived<number>(
    calculateTotalAssets(this.accountBalances, false),
  );

  /** 今すぐ使える残高（`includeInSpendable: true` の口座合算・ロック貯蓄除外） */
  readonly spendableBalance = $derived<number>(
    calculateSpendableBalance(this.accountBalances, false),
  );

  /** 選択中の対象月の収支サマリ */
  readonly currentMonthSummary = $derived<MonthlySummary>(
    calculateMonthlySummary(this.transactions, this.selectedYearMonth),
  );

  /** 選択中の対象月の日別収支サマリ */
  readonly currentMonthDailyCashflows = $derived<DailyCashflowSummary[]>(
    calculateDailyCashflows(this.transactions, this.selectedYearMonth),
  );

  /** 選択中の対象月のカテゴリ別支出集計 */
  readonly currentMonthCategoryExpenses = $derived<CategoryExpenseSummary[]>(
    calculateCategoryExpenses(
      this.transactions,
      this.categories,
      this.selectedYearMonth,
    ),
  );

  /** 選択中の対象月の予算消化状況一覧 */
  readonly currentMonthBudgetProgresses = $derived<BudgetProgress[]>(
    calculateAllBudgetProgresses(
      this.budgets,
      this.transactions,
      this.selectedYearMonth,
      this.categories,
    ),
  );

  /** 数式ウィジェット・カスタムページ向けの集計変数マップ */
  readonly formulaVariables = $derived<Map<string, number>>(
    buildFormulaVariables(
      this.accounts,
      this.transactions,
      this.categories,
      this.selectedYearMonth,
      this.accountCategories,
    ),
  );

  /** 新しい順に並んだ全取引一覧 */
  readonly sortedTransactions = $derived<Transaction[]>(
    [...this.transactions].sort(compareTransactionsDesc),
  );

  /** 表示順で並んだカスタムページ一覧 */
  readonly sortedCustomPages = $derived<CustomPage[]>(
    [...this.customPages].sort((a, b) => a.sortOrder - b.sortOrder),
  );

  /** 初期画面となる既定のカスタムページパス（既定は `pages/home`）を返す */
  getDefaultHomePagePath(): string {
    const homePage = this.sortedCustomPages.find(
      (page) => page.slug === DEFAULT_HOME_PAGE_SLUG,
    );
    if (homePage) {
      return `pages/${homePage.slug}`;
    }
    const firstPage = this.sortedCustomPages[0];
    if (firstPage) {
      return `pages/${firstPage.slug}`;
    }
    return "pages";
  }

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
      await initializeDatabase(this.database);
      await this.loadAllTables();
      this.initialized = true;
    } catch (err) {
      this.errorMessage =
        err instanceof Error ? err.message : "データの読み込みに失敗しました。";
    } finally {
      this.isLoading = false;
    }
  }

  /** 全財務データを読み込むエイリアス（PIN 解除後の遅延ロード等で使用） */
  async loadAll(): Promise<void> {
    await this.init();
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

  /** 対象年月を前後へ移動する */
  shiftSelectedMonth(deltaMonths: number): void {
    const [yStr, mStr] = this.selectedYearMonth.split("-");
    const year = Number(yStr);
    const month = Number(mStr);
    if (!Number.isFinite(year) || !Number.isFinite(month)) {
      this.selectedYearMonth = getCurrentYearMonth();
      return;
    }
    const nextDate = new Date(year, month - 1 + deltaMonths, 1);
    const yyyy = nextDate.getFullYear();
    const mm = String(nextDate.getMonth() + 1).padStart(2, "0");
    this.selectedYearMonth = `${yyyy}-${mm}`;
  }

  /**
   * 手動入力の取引を 2 層データモデル（`RawEvent` + `Transaction`）として永続化する
   */
  async addManualTransaction(
    input: ManualTransactionInput,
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
      externalId: null,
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

    await this.database.transaction(
      "rw",
      [this.database.rawEvents, this.database.transactions],
      async () => {
        await this.database.rawEvents.add(rawEvent);
        await this.database.transactions.add(transaction);
      },
    );

    this.rawEvents = [rawEvent, ...this.rawEvents];
    this.transactions = [transaction, ...this.transactions];
    return transaction;
  }

  /**
   * 既存取引を編集・更新する（元の生ログ `RawEvent` 群は非破壊で保持する）
   */
  async updateTransaction(
    transactionId: string,
    input: ManualTransactionInput,
  ): Promise<Transaction> {
    const existing = this.transactionsById.get(transactionId);
    if (!existing) {
      throw new Error("更新対象の取引が見つかりません。");
    }

    const now = new Date().toISOString();
    const updated: Transaction = {
      ...safeDeepClone(existing),
      date: input.date,
      type: input.type,
      amount: Math.abs(input.amount),
      accountId: input.accountId,
      toAccountId: input.type === "transfer" ? input.toAccountId : undefined,
      categoryId: input.type === "transfer" ? undefined : input.categoryId,
      payee: input.payee.trim(),
      description: input.description.trim(),
      userEdited: true,
      updatedAt: now,
    };

    await this.database.transactions.put(safeDeepClone(updated));
    const idx = this.transactions.findIndex((tx) => tx.id === transactionId);
    if (idx >= 0) {
      const next = this.transactions.slice();
      next[idx] = updated;
      this.transactions = next;
    }
    return updated;
  }

  /**
   * タイムライン等から既存取引のカテゴリ・メモだけを素早く単一差分更新する
   */
  async quickUpdateTransaction(
    transactionId: string,
    patch: { categoryId?: string; description?: string },
  ): Promise<Transaction> {
    const existing = this.transactionsById.get(transactionId);
    if (!existing) {
      throw new Error("更新対象の取引が見つかりません。");
    }
    const now = new Date().toISOString();
    const updated: Transaction = {
      ...safeDeepClone(existing),
      categoryId:
        existing.type === "transfer"
          ? undefined
          : patch.categoryId !== undefined
            ? patch.categoryId || undefined
            : existing.categoryId,
      description:
        patch.description !== undefined
          ? patch.description.trim()
          : existing.description,
      userEdited: true,
      updatedAt: now,
    };
    await this.database.transactions.put(safeDeepClone(updated));
    const idx = this.transactions.findIndex((tx) => tx.id === transactionId);
    if (idx >= 0) {
      const next = this.transactions.slice();
      next[idx] = updated;
      this.transactions = next;
    }
    return updated;
  }

  /** 指定 ID の取引を削除する */
  async deleteTransaction(transactionId: string): Promise<void> {
    await this.database.transactions.delete(transactionId);
    this.transactions = this.transactions.filter(
      (tx) => tx.id !== transactionId,
    );
  }

  /** 指定取引に紐づく統合元 `RawEvent` 一覧を取得する */
  getRawEventsForTransaction(tx: Transaction): RawEvent[] {
    const map = this.rawEventsById;
    return tx.rawEventIds
      .map((id) => map.get(id))
      .filter((ev): ev is RawEvent => ev !== undefined);
  }

  /**
   * 統合された取引を手動解除し、元の各 `RawEvent` 単位の取引へ分割永続化する
   */
  async splitTransactionById(transactionId: string): Promise<Transaction[]> {
    const target = this.transactions.find((tx) => tx.id === transactionId);
    if (!target) {
      throw new Error("分割対象の取引が見つかりません。");
    }

    const snapshotTx = safeDeepClone(target);
    const snapshotRawMap = new Map(
      this.rawEvents.map((ev) => [ev.id, safeDeepClone(ev)]),
    );

    const splitted = splitTransaction(snapshotTx, snapshotRawMap, {
      categories: safeDeepClone(this.categories),
    });

    await this.database.transaction(
      "rw",
      [this.database.transactions],
      async () => {
        await this.database.transactions.delete(transactionId);
        await this.database.transactions.bulkPut(safeDeepClone(splitted));
      },
    );

    this.transactions = [
      ...splitted,
      ...this.transactions.filter((tx) => tx.id !== transactionId),
    ];
    return splitted;
  }

  /**
   * 選択された複数取引を手動で 1 件へ統合し永続化する
   */
  async mergeTransactionsByIds(
    transactionIds: readonly string[],
    asTransfer: boolean = false,
  ): Promise<Transaction> {
    const idSet = new Set(transactionIds);
    const targets = this.transactions
      .filter((tx) => idSet.has(tx.id))
      .map((tx) => safeDeepClone(tx));

    if (targets.length < 2) {
      throw new Error("統合するには 2 件以上の取引を選択してください。");
    }

    const merged = mergeTransactions(targets, { asTransfer });
    const removeIds = targets
      .map((tx) => tx.id)
      .filter((id) => id !== merged.id);

    await this.database.transaction(
      "rw",
      [this.database.transactions],
      async () => {
        if (removeIds.length > 0) {
          await this.database.transactions.bulkDelete(removeIds);
        }
        await this.database.transactions.put(safeDeepClone(merged));
      },
    );

    this.transactions = [
      merged,
      ...this.transactions.filter((tx) => !idSet.has(tx.id)),
    ];
    return merged;
  }

  /**
   * 既存取引全体に対して重複名寄せ・振替チェーン統合を実行する
   */
  async reconcileExistingTransactions(): Promise<{
    duplicatesMergedCount: number;
    transferChainsMergedCount: number;
  }> {
    const snapshotTxs = safeDeepClone(this.transactions);
    const snapshotAccounts = safeDeepClone(this.accounts);
    const snapshotAccountCategories = safeDeepClone(this.accountCategories);
    const snapshotCategories = safeDeepClone(this.categories);
    const rawMap = new Map(
      this.rawEvents.map((ev) => [ev.id, safeDeepClone(ev)]),
    );

    const result = reconcileTransactions(snapshotTxs, rawMap, {
      accounts: snapshotAccounts,
      accountCategories: snapshotAccountCategories,
      categories: snapshotCategories,
    });

    await this.database.transaction(
      "rw",
      [this.database.transactions],
      async () => {
        await this.database.transactions.clear();
        if (result.transactions.length > 0) {
          await this.database.transactions.bulkPut(
            safeDeepClone(result.transactions),
          );
        }
      },
    );

    this.transactions = result.transactions;
    return {
      duplicatesMergedCount: result.duplicatesMergedCount,
      transferChainsMergedCount: result.transferChainsMergedCount,
    };
  }

  /**
   * 既存取引が参照中の `RawEvent.id` および `[source, externalId]` キー集合を軽量取得する
   */
  getActiveImportedRawEventKeys(): ActiveImportedRawEventKeys {
    return collectActiveImportedRawEventKeys(this.transactions, this.rawEvents);
  }

  /**
   * インポート対象 `RawEvent` 群をプレビュー確認する（DB は変更しない）
   *
   * `this.transactions` / `this.rawEvents` は `$state.raw` かつ `previewRawEventImport` は非破壊の純粋関数のため、
   * 不要なディープクローンを避けて大量明細でも高速にプレビュー算出する。
   */
  previewImport(
    incomingRawEvents: readonly RawEvent[],
    options: ReconcileOptions = {},
  ): ImportReconcilePreview {
    return previewRawEventImport(
      safeDeepClone(incomingRawEvents),
      this.transactions,
      this.rawEvents,
      {
        accounts: safeDeepClone(this.accounts),
        accountCategories: safeDeepClone(this.accountCategories),
        categories: safeDeepClone(this.categories),
        ...options,
      },
    );
  }

  /**
   * 外部/ファイルインポート由来の `RawEvent` 群を名寄せ付きで Dexie へ一括保存する
   */
  async commitImportedRawEvents(
    incomingRawEvents: readonly RawEvent[],
    options: ReconcileOptions = {},
  ): Promise<ImportReconcilePreview> {
    const cleanIncoming = safeDeepClone(incomingRawEvents);
    const preview = previewRawEventImport(
      cleanIncoming,
      safeDeepClone(this.transactions),
      safeDeepClone(this.rawEvents),
      {
        accounts: safeDeepClone(this.accounts),
        accountCategories: safeDeepClone(this.accountCategories),
        categories: safeDeepClone(this.categories),
        ...options,
      },
    );

    const upsertList = [
      ...preview.transactionsToUpdate,
      ...preview.transactionsToCreate,
    ];
    const cleanAcceptedRaws = safeDeepClone(preview.acceptedRawEvents);
    const cleanUpserts = safeDeepClone(upsertList);

    await this.database.transaction(
      "rw",
      [this.database.rawEvents, this.database.transactions],
      async () => {
        if (cleanAcceptedRaws.length > 0) {
          await this.database.rawEvents.bulkPut(cleanAcceptedRaws);
        }
        if (preview.transactionIdsToRemove.length > 0) {
          await this.database.transactions.bulkDelete(
            preview.transactionIdsToRemove,
          );
        }
        if (cleanUpserts.length > 0) {
          await this.database.transactions.bulkPut(cleanUpserts);
        }
      },
    );

    // 全テーブル再読込を避け、メモリ上の配列を 1 回だけ差し替えて高速反映する
    if (cleanAcceptedRaws.length > 0) {
      const nextRawMap = new Map<string, RawEvent>(
        this.rawEvents.map((ev) => [ev.id, ev]),
      );
      for (const ev of cleanAcceptedRaws) {
        nextRawMap.set(ev.id, ev);
      }
      this.rawEvents = Array.from(nextRawMap.values());
    }

    if (preview.transactionIdsToRemove.length > 0 || cleanUpserts.length > 0) {
      const removeSet = new Set(preview.transactionIdsToRemove);
      const updatedMap = new Map<string, Transaction>(
        cleanUpserts.map((tx) => [tx.id, tx]),
      );
      const nextTransactions: Transaction[] = [];
      for (const tx of this.transactions) {
        if (removeSet.has(tx.id)) {
          continue;
        }
        const replaced = updatedMap.get(tx.id);
        if (replaced) {
          nextTransactions.push(replaced);
          updatedMap.delete(tx.id);
        } else {
          nextTransactions.push(tx);
        }
      }
      for (const created of updatedMap.values()) {
        nextTransactions.push(created);
      }
      this.transactions = nextTransactions;
    }

    return preview;
  }

  /**
   * 確定した口座・カテゴリマッピングドラフトを永続化し、コネクター結果を一括取り込みする
   */
  async commitMappedConnectorResult(
    result: ConnectorResult,
    options: {
      accountDrafts: readonly AccountMappingDraft[];
      categoryDrafts: readonly CategoryMappingDraft[];
      defaultAccountId?: string | null;
      selectedEventIds?: ReadonlySet<string>;
    },
  ): Promise<ConnectorImportSummary> {
    const now = new Date().toISOString();
    const createdAccountNames: string[] = [];
    const createdCategoryNames: string[] = [];
    const newAccountsToPersist: Account[] = [];
    const newCategoriesToPersist: Category[] = [];
    const rulesToPersist: ImportMappingRule[] = [];

    const accountMap = new Map<string, string | null>();
    const categoryMap = new Map<string, string | null>();

    let nextAccSortOrder =
      this.accounts.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1;
    const existingAccByNormName = new Map(
      this.accounts.map((a) => [normalizeMappingKey(a.name), a]),
    );

    for (const draft of options.accountDrafts) {
      const normKey = normalizeMappingKey(draft.sourceKey);
      const ruleId = buildAccountMappingRuleId(draft.sourceKey);

      if (draft.action === "unlinked") {
        accountMap.set(normKey, null);
        rulesToPersist.push({
          id: ruleId,
          kind: "account",
          sourceKey: draft.sourceKey,
          action: "unlinked",
          targetId: null,
          accountCategoryId: draft.accountCategoryId,
          icon: draft.icon,
          updatedAt: now,
        });
      } else if (draft.action === "merge" && draft.targetId) {
        accountMap.set(normKey, draft.targetId);
        rulesToPersist.push({
          id: ruleId,
          kind: "account",
          sourceKey: draft.sourceKey,
          action: "merge",
          targetId: draft.targetId,
          accountCategoryId: draft.accountCategoryId,
          icon: draft.icon,
          updatedAt: now,
        });
      } else {
        const already = existingAccByNormName.get(normKey);
        if (already) {
          accountMap.set(normKey, already.id);
          rulesToPersist.push({
            id: ruleId,
            kind: "account",
            sourceKey: draft.sourceKey,
            action: "merge",
            targetId: already.id,
            accountCategoryId: already.categoryId,
            icon: already.icon,
            updatedAt: now,
          });
        } else {
          const resolvedCategoryId = this.accountCategoriesById.has(
            draft.accountCategoryId,
          )
            ? draft.accountCategoryId
            : (this.sortedAccountCategories[0]?.id ??
              DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash);
          const created: Account = {
            id: crypto.randomUUID(),
            name: draft.sourceKey.trim(),
            categoryId: resolvedCategoryId,
            initialBalance: 0,
            linkedAccountId: null,
            linkBehavior: "none",
            icon: draft.icon || "account_balance_wallet",
            sortOrder: nextAccSortOrder++,
            archived: false,
            createdAt: now,
            updatedAt: now,
          };
          newAccountsToPersist.push(created);
          existingAccByNormName.set(normKey, created);
          createdAccountNames.push(created.name);
          accountMap.set(normKey, created.id);
          rulesToPersist.push({
            id: ruleId,
            kind: "account",
            sourceKey: draft.sourceKey,
            action: "merge",
            targetId: created.id,
            accountCategoryId: created.categoryId,
            icon: created.icon,
            updatedAt: now,
          });
        }
      }
    }

    let nextExpSortOrder =
      this.categories
        .filter((c) => c.kind === "expense")
        .reduce((max, c) => Math.max(max, c.sortOrder), 0) + 1;
    let nextIncSortOrder =
      this.categories
        .filter((c) => c.kind === "income")
        .reduce((max, c) => Math.max(max, c.sortOrder), 100) + 1;

    // 既存＋本インポート内で作成したカテゴリを `(kind, parentId ?? "", normName)` で即時索引化（同名自動合流用）
    const catByCompositeKey = new Map<string, Category>();
    const catById = new Map<string, Category>();
    const registerCat = (cat: Category) => {
      catById.set(cat.id, cat);
      const compKey = `${cat.kind}:${cat.parentId ?? ""}:${normalizeMappingKey(cat.name)}`;
      if (!catByCompositeKey.has(compKey)) {
        catByCompositeKey.set(compKey, cat);
      }
    };
    for (const cat of this.categories) {
      if (!cat.archived) {
        registerCat(cat);
      }
    }

    const ensureCategoryInBatch = (
      specText: string,
      kind: CategoryKind,
      color: string,
      icon: string,
    ): Category | null => {
      const parsed = parseCategoryNameSpec(specText);
      if (!parsed) {
        return null;
      }
      let parentId: string | null = null;
      if (parsed.parentName) {
        const parentKey = `${kind}::${normalizeMappingKey(parsed.parentName)}`;
        let parentCat = catByCompositeKey.get(parentKey);
        if (!parentCat) {
          parentCat = {
            id: crypto.randomUUID(),
            name: parsed.parentName,
            kind,
            parentId: null,
            color: color || pickCategoryColor(parsed.parentName),
            icon: icon || (kind === "income" ? "payments" : "category"),
            sortOrder:
              kind === "income" ? nextIncSortOrder++ : nextExpSortOrder++,
            archived: false,
          };
          newCategoriesToPersist.push(parentCat);
          registerCat(parentCat);
          createdCategoryNames.push(parentCat.name);
        }
        parentId = parentCat.id;
      }
      const targetKey = `${kind}:${parentId ?? ""}:${normalizeMappingKey(parsed.name)}`;
      const existingTarget = catByCompositeKey.get(targetKey);
      if (existingTarget) {
        return existingTarget;
      }
      const created: Category = {
        id: crypto.randomUUID(),
        name: parsed.name,
        kind,
        parentId,
        color: color || pickCategoryColor(parsed.name),
        icon: icon || (kind === "income" ? "payments" : "category"),
        sortOrder: kind === "income" ? nextIncSortOrder++ : nextExpSortOrder++,
        archived: false,
      };
      newCategoriesToPersist.push(created);
      registerCat(created);
      createdCategoryNames.push(
        parsed.parentName
          ? `${parsed.parentName} / ${created.name}`
          : created.name,
      );
      return created;
    };

    for (const draft of options.categoryDrafts) {
      const normKey = `${draft.categoryKind}:${normalizeMappingKey(draft.sourceKey)}`;
      const ruleId = buildCategoryMappingRuleId(
        draft.sourceKey,
        draft.categoryKind,
      );

      if (draft.action === "uncategorized") {
        categoryMap.set(normKey, null);
        rulesToPersist.push({
          id: ruleId,
          kind: "category",
          sourceKey: draft.sourceKey,
          categoryKind: draft.categoryKind,
          action: "uncategorized",
          targetId: null,
          color: draft.color,
          icon: draft.icon,
          updatedAt: now,
        });
      } else if (draft.action === "merge" && draft.targetId) {
        categoryMap.set(normKey, draft.targetId);
        rulesToPersist.push({
          id: ruleId,
          kind: "category",
          sourceKey: draft.sourceKey,
          categoryKind: draft.categoryKind,
          action: "merge",
          targetId: draft.targetId,
          color: draft.color,
          icon: draft.icon,
          updatedAt: now,
        });
      } else {
        const specText = (draft.customCategoryName || draft.sourceKey).trim();
        const resolved = ensureCategoryInBatch(
          specText,
          draft.categoryKind,
          draft.color,
          draft.icon,
        );
        if (!resolved) {
          categoryMap.set(normKey, null);
          rulesToPersist.push({
            id: ruleId,
            kind: "category",
            sourceKey: draft.sourceKey,
            categoryKind: draft.categoryKind,
            action: "uncategorized",
            targetId: null,
            color: draft.color,
            icon: draft.icon,
            updatedAt: now,
          });
        } else {
          categoryMap.set(normKey, resolved.id);
          rulesToPersist.push({
            id: ruleId,
            kind: "category",
            sourceKey: draft.sourceKey,
            categoryKind: draft.categoryKind,
            action: "custom_name",
            targetId: resolved.id,
            customCategoryName: specText,
            color: resolved.color,
            icon: resolved.icon,
            updatedAt: now,
          });
        }
      }
    }

    if (
      newAccountsToPersist.length > 0 ||
      newCategoriesToPersist.length > 0 ||
      rulesToPersist.length > 0
    ) {
      await this.database.transaction(
        "rw",
        [
          this.database.accounts,
          this.database.categories,
          this.database.importMappingRules,
        ],
        async () => {
          if (newAccountsToPersist.length > 0) {
            await this.database.accounts.bulkPut(
              safeDeepClone(newAccountsToPersist),
            );
          }
          if (newCategoriesToPersist.length > 0) {
            await this.database.categories.bulkPut(
              safeDeepClone(newCategoriesToPersist),
            );
          }
          if (rulesToPersist.length > 0) {
            await this.database.importMappingRules.bulkPut(
              safeDeepClone(rulesToPersist),
            );
          }
        },
      );

      if (newAccountsToPersist.length > 0) {
        this.accounts = [...this.accounts, ...newAccountsToPersist];
      }
      if (newCategoriesToPersist.length > 0) {
        this.categories = [...this.categories, ...newCategoriesToPersist];
      }
      if (rulesToPersist.length > 0) {
        const ruleMap = new Map(this.importMappingRules.map((r) => [r.id, r]));
        for (const r of rulesToPersist) {
          ruleMap.set(r.id, r);
        }
        this.importMappingRules = Array.from(ruleMap.values());
      }
    }

    const selectedEvents = options.selectedEventIds
      ? result.events.filter((ev) => options.selectedEventIds?.has(ev.id))
      : result.events;

    const mappedEvents = applyMappingsToRawEvents(
      selectedEvents,
      accountMap,
      categoryMap,
      options.defaultAccountId,
    );

    const preview = await this.commitImportedRawEvents(mappedEvents, {
      defaultAccountId: options.defaultAccountId,
    });

    return {
      connectorId: result.connectorId,
      extractedCount: mappedEvents.length,
      acceptedRawCount: preview.acceptedRawEvents.length,
      createdTransactionCount: preview.transactionsToCreate.length,
      updatedTransactionCount: preview.transactionsToUpdate.length,
      duplicateSkippedCount: preview.skippedAlreadyImportedCount,
      discardedCount: result.discarded.length,
      createdAccountNames,
      createdCategoryNames,
      warnings: [...result.warnings],
    };
  }

  /** 保存済みインポートマッピングルールを更新する */
  async saveImportMappingRule(rule: ImportMappingRule): Promise<void> {
    const clean = safeDeepClone({
      ...rule,
      updatedAt: new Date().toISOString(),
    });
    await this.database.importMappingRules.put(clean);
    const exists = this.importMappingRules.some((r) => r.id === clean.id);
    this.importMappingRules = exists
      ? this.importMappingRules.map((r) => (r.id === clean.id ? clean : r))
      : [...this.importMappingRules, clean];
  }

  /** 保存済みインポートマッピングルールを削除する */
  async deleteImportMappingRule(ruleId: string): Promise<void> {
    await this.database.importMappingRules.delete(ruleId);
    this.importMappingRules = this.importMappingRules.filter(
      (r) => r.id !== ruleId,
    );
  }

  /**
   * コネクター出力結果を未登録口座・カテゴリーの自動補完込みで取り込む
   */
  async commitConnectorResult(
    result: ConnectorResult,
    options: {
      defaultAccountId?: string;
      autoCreateMissing?: boolean;
      selectedEventIds?: ReadonlySet<string>;
    } = {},
  ): Promise<ConnectorImportSummary> {
    const autoCreate = options.autoCreateMissing ?? true;
    const createdAccountNames: string[] = [];
    const createdCategoryNames: string[] = [];

    if (autoCreate) {
      const missingAccounts = filterMissingSuggestedAccounts(
        result.suggestedAccounts,
        this.accounts,
      );
      for (const acc of missingAccounts) {
        const saved = await this.saveAccount({
          name: acc.name,
          categoryId: acc.categoryId,
          initialBalance: 0,
          icon: acc.icon,
        });
        createdAccountNames.push(saved.name);
      }

      const missingCategories = filterMissingSuggestedCategories(
        result.suggestedCategories,
        this.categories,
      );
      for (const cat of missingCategories) {
        const saved = await this.saveCategory({
          name: cat.name,
          kind: cat.kind,
          color: cat.color ?? "#90a4ae",
          icon: cat.icon ?? "category",
        });
        createdCategoryNames.push(saved.name);
      }
    }

    const accountByName = new Map(
      this.accounts.map((a) => [a.name.trim().toLowerCase(), a.id]),
    );

    const targetEvents = (
      options.selectedEventIds
        ? result.events.filter((ev) => options.selectedEventIds?.has(ev.id))
        : result.events
    ).map((ev) => {
      const cloned = safeDeepClone(ev);
      const hint =
        typeof cloned.payload.accountNameHint === "string"
          ? cloned.payload.accountNameHint.trim().toLowerCase()
          : "";
      if (hint && accountByName.has(hint)) {
        cloned.accountId = accountByName.get(hint);
      } else if (!cloned.accountId && options.defaultAccountId) {
        cloned.accountId = options.defaultAccountId;
      }
      return cloned;
    });

    const preview = await this.commitImportedRawEvents(targetEvents, {
      defaultAccountId: options.defaultAccountId,
    });

    return {
      connectorId: result.connectorId,
      extractedCount: targetEvents.length,
      acceptedRawCount: preview.acceptedRawEvents.length,
      createdTransactionCount: preview.transactionsToCreate.length,
      updatedTransactionCount: preview.transactionsToUpdate.length,
      duplicateSkippedCount: preview.skippedAlreadyImportedCount,
      discardedCount: result.discarded.length,
      createdAccountNames,
      createdCategoryNames,
      warnings: [...result.warnings],
    };
  }

  /**
   * ドッグフーディング用：ローカルの取引（Transaction）と生ログ（RawEvent）のみを初期化する
   *
   * 口座・カテゴリ・予算・ウィジェット・設定・PIN ロックは保持する。
   */
  async resetTransactionsAndRawEvents(): Promise<{
    deletedTransactions: number;
    deletedRawEvents: number;
  }> {
    const deletedTransactions = this.transactions.length;
    const deletedRawEvents = this.rawEvents.length;
    await this.database.transaction(
      "rw",
      [this.database.transactions, this.database.rawEvents],
      async () => {
        await this.database.transactions.clear();
        await this.database.rawEvents.clear();
      },
    );
    this.transactions = [];
    this.rawEvents = [];
    return { deletedTransactions, deletedRawEvents };
  }

  // ===========================================================================
  // 口座カテゴリ管理 CRUD
  // ===========================================================================

  /** 口座カテゴリを作成または更新する */
  async saveAccountCategory(
    input: SaveAccountCategoryInput,
  ): Promise<AccountCategory> {
    const trimmedName = input.name.trim();
    if (!trimmedName) {
      throw new Error("口座カテゴリ名を入力してください。");
    }
    const existing = input.id
      ? this.accountCategories.find((c) => c.id === input.id)
      : undefined;

    const record: AccountCategory = existing
      ? {
          ...safeDeepClone(existing),
          name: trimmedName,
          icon: input.icon?.trim() || existing.icon,
          showBalance: input.showBalance,
          includeInTotalAssets: input.showBalance
            ? input.includeInTotalAssets
            : false,
          includeInSpendable:
            input.showBalance && input.includeInTotalAssets
              ? input.includeInSpendable
              : input.showBalance
                ? input.includeInSpendable
                : false,
        }
      : {
          id: crypto.randomUUID(),
          name: trimmedName,
          icon: input.icon?.trim() || "account_balance_wallet",
          showBalance: input.showBalance,
          includeInTotalAssets: input.showBalance
            ? input.includeInTotalAssets
            : false,
          includeInSpendable: input.showBalance
            ? input.includeInSpendable
            : false,
          sortOrder:
            this.accountCategories.reduce(
              (max, c) => Math.max(max, c.sortOrder),
              -1,
            ) + 1,
        };

    await this.database.accountCategories.put(safeDeepClone(record));
    if (existing) {
      this.accountCategories = this.accountCategories.map((c) =>
        c.id === record.id ? record : c,
      );
    } else {
      this.accountCategories = [...this.accountCategories, record];
    }
    return record;
  }

  /** 口座カテゴリを削除する（口座で使用中の場合は保護エラーを返す） */
  async deleteAccountCategory(
    categoryId: string,
  ): Promise<{ deleted: boolean; reason?: string }> {
    const inUse = this.accounts.some((acc) => acc.categoryId === categoryId);
    if (inUse) {
      return {
        deleted: false,
        reason:
          "この口座カテゴリを使用中の口座が存在するため削除できません。先に口座のカテゴリを変更してください。",
      };
    }
    if (this.accountCategories.length <= 1) {
      return {
        deleted: false,
        reason: "最低 1 つの口座カテゴリが必要です。",
      };
    }
    await this.database.accountCategories.delete(categoryId);
    this.accountCategories = this.accountCategories.filter(
      (c) => c.id !== categoryId,
    );
    return { deleted: true };
  }

  // ===========================================================================
  // 口座管理 CRUD
  // ===========================================================================

  /** 口座を作成または更新する */
  async saveAccount(input: SaveAccountInput): Promise<Account> {
    const trimmedName = input.name.trim();
    if (!trimmedName) {
      throw new Error("口座名を入力してください。");
    }
    if (!Number.isFinite(input.initialBalance)) {
      throw new Error("初期残高には有効な数値を入力してください。");
    }

    const now = new Date().toISOString();
    const existing = input.id
      ? this.accounts.find((a) => a.id === input.id)
      : undefined;

    const resolvedCategoryId = this.accountCategoriesById.has(input.categoryId)
      ? input.categoryId
      : (this.sortedAccountCategories[0]?.id ??
        DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash);

    const nextId = existing?.id ?? crypto.randomUUID();
    const rawLinkedId =
      input.linkedAccountId === undefined
        ? (existing?.linkedAccountId ?? null)
        : input.linkedAccountId || null;
    const normalizedLinkedId = rawLinkedId === nextId ? null : rawLinkedId;
    const nextBehavior: AccountLinkBehavior =
      input.linkBehavior ?? existing?.linkBehavior ?? "none";

    const record: Account = existing
      ? {
          ...safeDeepClone(existing),
          name: trimmedName,
          categoryId: resolvedCategoryId,
          initialBalance: Math.round(input.initialBalance),
          linkedAccountId: nextBehavior === "none" ? null : normalizedLinkedId,
          linkBehavior: nextBehavior,
          color: input.color?.trim() || undefined,
          icon: input.icon?.trim() || existing.icon,
          archived: input.archived ?? existing.archived,
          updatedAt: now,
        }
      : {
          id: nextId,
          name: trimmedName,
          categoryId: resolvedCategoryId,
          initialBalance: Math.round(input.initialBalance),
          linkedAccountId: nextBehavior === "none" ? null : normalizedLinkedId,
          linkBehavior: nextBehavior,
          color: input.color?.trim() || undefined,
          icon: input.icon?.trim() || "account_balance_wallet",
          sortOrder:
            this.accounts.reduce((max, a) => Math.max(max, a.sortOrder), -1) +
            1,
          archived: input.archived ?? false,
          createdAt: now,
          updatedAt: now,
        };

    await this.database.accounts.put(safeDeepClone(record));
    if (existing) {
      this.accounts = this.accounts.map((a) =>
        a.id === record.id ? record : a,
      );
    } else {
      this.accounts = [...this.accounts, record];
    }
    return record;
  }

  /** 口座の並び順を上下へ移動する（`visibleOnly` 指定時は非アーカイブ口座同士で直接入れ替える） */
  async moveAccount(
    accountId: string,
    direction: "up" | "down",
    options: { visibleOnly?: boolean } = {},
  ): Promise<void> {
    const updated = reorderAccountList(
      this.sortedAccounts,
      accountId,
      direction,
      options.visibleOnly ?? false,
    );
    if (!updated) {
      return;
    }

    await this.database.accounts.bulkPut(safeDeepClone(updated));
    this.accounts = updated;
  }

  /** 口座のアーカイブ状態を切り替える */
  async toggleAccountArchived(accountId: string): Promise<void> {
    const existing = this.accounts.find((a) => a.id === accountId);
    if (!existing) {
      return;
    }
    const updated: Account = {
      ...safeDeepClone(existing),
      archived: !existing.archived,
      updatedAt: new Date().toISOString(),
    };
    await this.database.accounts.put(safeDeepClone(updated));
    this.accounts = this.accounts.map((a) =>
      a.id === accountId ? updated : a,
    );
  }

  /** 取引が紐付いていない口座のみ削除する（使用中の場合は保護エラーを返す） */
  async deleteAccount(
    accountId: string,
  ): Promise<{ deleted: boolean; reason?: string }> {
    const usedInTransactions = this.transactions.some(
      (tx) => tx.accountId === accountId || tx.toAccountId === accountId,
    );
    if (usedInTransactions) {
      return {
        deleted: false,
        reason:
          "この口座を参照する取引が存在するため削除できません。代わりにアーカイブしてください。",
      };
    }
    if (this.accounts.length <= 1) {
      return {
        deleted: false,
        reason: "最低 1 つの口座が必要です。",
      };
    }
    await this.database.accounts.delete(accountId);
    this.accounts = this.accounts.filter((a) => a.id !== accountId);
    return { deleted: true };
  }

  // ===========================================================================
  // カテゴリ管理 CRUD
  // ===========================================================================

  /** カテゴリを作成または更新する */
  async saveCategory(input: SaveCategoryInput): Promise<Category> {
    const trimmedName = input.name.trim();
    if (!trimmedName) {
      throw new Error("カテゴリ名を入力してください。");
    }
    const existing = input.id
      ? this.categories.find((c) => c.id === input.id)
      : undefined;

    const rawParentId =
      input.parentId === undefined
        ? (existing?.parentId ?? null)
        : input.parentId || null;
    // 自己参照・存在しない親・異なる収支区分・2階層超えを防止
    const validParent =
      rawParentId && rawParentId !== existing?.id
        ? this.categories.find(
            (c) => c.id === rawParentId && c.kind === input.kind && !c.parentId,
          )
        : undefined;
    const resolvedParentId = validParent ? validParent.id : null;

    const record: Category = existing
      ? {
          ...safeDeepClone(existing),
          name: trimmedName,
          kind: input.kind,
          parentId: resolvedParentId,
          color: input.color,
          icon: input.icon.trim() || existing.icon,
          archived: input.archived ?? existing.archived,
        }
      : {
          id: crypto.randomUUID(),
          name: trimmedName,
          kind: input.kind,
          parentId: resolvedParentId,
          color: input.color || pickCategoryColor(trimmedName),
          icon:
            input.icon.trim() ||
            (input.kind === "income" ? "payments" : "category"),
          sortOrder:
            this.categories.reduce((max, c) => Math.max(max, c.sortOrder), 0) +
            1,
          archived: input.archived ?? false,
        };

    await this.database.categories.put(safeDeepClone(record));
    if (existing) {
      this.categories = this.categories.map((c) =>
        c.id === record.id ? record : c,
      );
    } else {
      this.categories = [...this.categories, record];
    }
    return record;
  }

  /**
   * 文字列指定（単一名または `親 / 子`）からカテゴリを確保する（同名既存があれば自動合流）
   */
  async ensureCategoryByNameSpec(
    spec: string,
    kind: CategoryKind,
    options: { parentId?: string | null; color?: string; icon?: string } = {},
  ): Promise<Category> {
    const parsed = parseCategoryNameSpec(spec);
    if (!parsed) {
      throw new Error("カテゴリ名を入力してください。");
    }

    let parentId: string | null = options.parentId ?? null;
    if (parsed.parentName) {
      const normParent = normalizeMappingKey(parsed.parentName);
      const existingParent = this.categories.find(
        (c) =>
          !c.archived &&
          c.kind === kind &&
          !c.parentId &&
          normalizeMappingKey(c.name) === normParent,
      );
      if (existingParent) {
        parentId = existingParent.id;
      } else {
        const createdParent = await this.saveCategory({
          name: parsed.parentName,
          kind,
          parentId: null,
          color: options.color ?? pickCategoryColor(parsed.parentName),
          icon: options.icon ?? (kind === "income" ? "payments" : "category"),
        });
        parentId = createdParent.id;
      }
    }

    const normName = normalizeMappingKey(parsed.name);
    const existingTarget = this.categories.find(
      (c) =>
        !c.archived &&
        c.kind === kind &&
        (c.parentId ?? null) === parentId &&
        normalizeMappingKey(c.name) === normName,
    );
    if (existingTarget) {
      return existingTarget;
    }

    return this.saveCategory({
      name: parsed.name,
      kind,
      parentId,
      color: options.color ?? pickCategoryColor(parsed.name),
      icon: options.icon ?? (kind === "income" ? "payments" : "category"),
    });
  }

  /** カテゴリの並び順を同一区分（支出/収入）内で上下へ移動する */
  async moveCategory(
    categoryId: string,
    direction: "up" | "down",
  ): Promise<void> {
    const target = this.categories.find((c) => c.id === categoryId);
    if (!target) {
      return;
    }
    const sameKind = this.sortedCategories.filter(
      (c) => c.kind === target.kind,
    );
    const idx = sameKind.findIndex((c) => c.id === categoryId);
    const swapIdx = direction === "up" ? idx - 1 : idx + 1;
    if (idx < 0 || swapIdx < 0 || swapIdx >= sameKind.length) {
      return;
    }

    const nextSameKind = [...sameKind];
    const tmp = nextSameKind[idx];
    nextSameKind[idx] = nextSameKind[swapIdx];
    nextSameKind[swapIdx] = tmp;

    const baseOffset = target.kind === "income" ? 100 : 0;
    const updatedSameKind = nextSameKind.map((cat, index) => ({
      ...safeDeepClone(cat),
      sortOrder: baseOffset + index,
    }));

    await this.database.categories.bulkPut(safeDeepClone(updatedSameKind));
    const updatedMap = new Map(updatedSameKind.map((c) => [c.id, c]));
    this.categories = this.categories.map((c) => updatedMap.get(c.id) ?? c);
  }

  /** カテゴリのアーカイブ状態を切り替える */
  async toggleCategoryArchived(categoryId: string): Promise<void> {
    const existing = this.categories.find((c) => c.id === categoryId);
    if (!existing) {
      return;
    }
    const updated: Category = {
      ...safeDeepClone(existing),
      archived: !existing.archived,
    };
    await this.database.categories.put(safeDeepClone(updated));
    this.categories = this.categories.map((c) =>
      c.id === categoryId ? updated : c,
    );
  }

  // ===========================================================================
  // 予算管理 CRUD
  // ===========================================================================

  /** 予算を作成または同一 `(yearMonth, categoryId)` の既存予算を upsert 更新する */
  async saveBudget(input: SaveBudgetInput): Promise<Budget> {
    const { saved, removedDuplicateIds } = await upsertBudgetRecord(
      this.database,
      input,
    );
    const removedSet = new Set(removedDuplicateIds);
    const remaining = this.budgets.filter((b) => !removedSet.has(b.id));
    const exists = remaining.some((b) => b.id === saved.id);
    this.budgets = exists
      ? remaining.map((b) => (b.id === saved.id ? saved : b))
      : [...remaining, saved];
    return saved;
  }

  /** 予算を削除する */
  async deleteBudget(budgetId: string): Promise<void> {
    await this.database.budgets.delete(budgetId);
    this.budgets = this.budgets.filter((b) => b.id !== budgetId);
  }

  // ===========================================================================
  // カスタムページ管理 CRUD
  // ===========================================================================

  /** カスタムページを作成または更新する */
  async saveCustomPage(input: SaveCustomPageInput): Promise<CustomPage> {
    const title = input.title.trim();
    if (!title) {
      throw new Error("ページタイトルを入力してください。");
    }
    const cleanSlug =
      input.slug
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, "-")
        .replace(/^-+|-+$/g, "") || `page-${Date.now()}`;

    const duplicateSlug = this.customPages.find(
      (p) => p.slug === cleanSlug && p.id !== input.id,
    );
    if (duplicateSlug) {
      throw new Error(`スラッグ '${cleanSlug}' は既に使用されています。`);
    }

    const normalizedWidgets: MarkdownWidget[] = safeDeepClone(
      input.widgets,
    ).map((widget, index) => ({
      id: widget.id?.trim() || crypto.randomUUID(),
      title: widget.title.trim(),
      span:
        widget.span === "third" ||
        widget.span === "half" ||
        widget.span === "full"
          ? widget.span
          : "full",
      markdown: widget.markdown,
      sortOrder: index,
      enabled: widget.enabled !== false,
    }));

    const now = new Date().toISOString();
    const existing = input.id
      ? this.customPages.find((p) => p.id === input.id)
      : undefined;

    const record: CustomPage = existing
      ? {
          ...safeDeepClone(existing),
          slug: cleanSlug,
          title,
          icon: input.icon.trim() || "article",
          widgets: normalizedWidgets,
          updatedAt: now,
        }
      : {
          id: crypto.randomUUID(),
          slug: cleanSlug,
          title,
          icon: input.icon.trim() || "article",
          widgets: normalizedWidgets,
          sortOrder:
            this.customPages.reduce(
              (max, p) => Math.max(max, p.sortOrder),
              -1,
            ) + 1,
          createdAt: now,
          updatedAt: now,
        };

    await this.database.customPages.put(safeDeepClone(record));
    if (existing) {
      this.customPages = this.customPages.map((p) =>
        p.id === record.id ? record : p,
      );
    } else {
      this.customPages = [...this.customPages, record];
    }
    await this.settings.syncMenuWithCustomPages(this.sortedCustomPages, true);
    return record;
  }

  /** カスタムページを削除する */
  async deleteCustomPage(pageId: string): Promise<void> {
    await this.database.customPages.delete(pageId);
    this.customPages = this.customPages.filter((p) => p.id !== pageId);
    await this.settings.syncMenuWithCustomPages(this.sortedCustomPages, true);
  }

  // ===========================================================================
  // JSON バックアップ・復元
  // ===========================================================================

  /** 全テーブルデータを JSON バックアップ文字列として出力する */
  async exportBackupJson(): Promise<string> {
    return exportDatabaseBackup(this.database);
  }

  /**
   * JSON バックアップ文字列から全テーブルをアトミックに復元し、状態を再同期する
   *
   * 現在 PIN ロックが設定されている場合は、事前に現在の PIN を検証できた場合のみ復元を許可する。
   */
  async restoreFromBackupJson(
    jsonText: string,
    options: { currentPin?: string } = {},
  ): Promise<BackupSummaryCounts> {
    if (this.settings.isLocked) {
      throw new Error("画面ロック中はバックアップを復元できません。");
    }
    if (this.settings.hasPinConfigured) {
      const verification = await this.settings.verifyPinForSensitiveAction(
        options.currentPin ?? "",
      );
      if (!verification.ok) {
        throw new Error(
          verification.error ??
            "バックアップを復元するには現在の暗証番号（PIN）が必要です。",
        );
      }
    }
    const counts = await importDatabaseBackup(this.database, jsonText);
    await this.loadAllTables();
    await this.settings.reloadFromDatabase();
    return counts;
  }

  /** 口座 ID から表示名を取得する（O(1) Map ルックアップ） */
  getAccountName(accountId?: string | null): string {
    if (accountId === null) {
      return "口座なし";
    }
    if (!accountId) {
      return "未設定";
    }
    return this.accountsById.get(accountId)?.name ?? "不明";
  }

  /** 口座カテゴリ ID からオブジェクトを取得する（O(1) Map ルックアップ） */
  getAccountCategory(categoryId?: string): AccountCategory | undefined {
    if (!categoryId) {
      return undefined;
    }
    return this.accountCategoriesById.get(categoryId);
  }

  /** カテゴリ ID から表示名（小カテゴリは `親 / 子`）を取得する */
  getCategoryName(categoryId?: string): string {
    if (!categoryId) {
      return "未分類";
    }
    const cat = this.categoriesById.get(categoryId);
    if (!cat) {
      return "未分類";
    }
    return formatCategoryDisplayName(cat, this.categoriesById);
  }

  /** 親カテゴリ→配下小カテゴリの順に整列した有効カテゴリ一覧を返す（`<select>` 用） */
  getOrderedCategoriesByKind(
    kind: CategoryKind,
    options: { includeArchived?: boolean } = {},
  ): Array<{ category: Category; depth: 0 | 1; label: string }> {
    const filtered = this.sortedCategories.filter(
      (c) => c.kind === kind && (options.includeArchived || !c.archived),
    );
    const parents = filtered.filter((c) => !c.parentId);
    const childrenByParent = new Map<string, Category[]>();
    const orphans: Category[] = [];

    for (const c of filtered) {
      if (!c.parentId) {
        continue;
      }
      const parent = filtered.find((p) => p.id === c.parentId);
      if (parent) {
        const list = childrenByParent.get(parent.id) ?? [];
        list.push(c);
        childrenByParent.set(parent.id, list);
      } else {
        orphans.push(c);
      }
    }

    const result: Array<{ category: Category; depth: 0 | 1; label: string }> =
      [];
    for (const parent of parents) {
      result.push({ category: parent, depth: 0, label: parent.name });
      const children = childrenByParent.get(parent.id) ?? [];
      for (const child of children) {
        result.push({
          category: child,
          depth: 1,
          label: `${parent.name} / ${child.name}`,
        });
      }
    }
    for (const orphan of orphans) {
      result.push({
        category: orphan,
        depth: 0,
        label: formatCategoryDisplayName(orphan, this.categoriesById),
      });
    }
    return result;
  }

  /** カテゴリ ID からオブジェクトを取得する（O(1) Map ルックアップ） */
  getCategory(categoryId?: string): Category | undefined {
    if (!categoryId) {
      return undefined;
    }
    return this.categoriesById.get(categoryId);
  }

  private async loadAllTables(): Promise<void> {
    const [
      accountCategories,
      accounts,
      categories,
      rawEvents,
      transactions,
      budgets,
      customPages,
      importMappingRules,
    ] = await Promise.all([
      this.database.accountCategories.orderBy("sortOrder").toArray(),
      this.database.accounts.orderBy("sortOrder").toArray(),
      this.database.categories.orderBy("sortOrder").toArray(),
      this.database.rawEvents.toArray(),
      this.database.transactions.toArray(),
      this.database.budgets.toArray(),
      this.database.customPages.orderBy("sortOrder").toArray(),
      this.database.importMappingRules.toArray(),
    ]);
    this.accountCategories = accountCategories;
    this.accounts = accounts;
    this.categories = categories;
    this.rawEvents = rawEvents;
    this.transactions = transactions;
    this.budgets = budgets;
    this.customPages = customPages;
    this.importMappingRules = importMappingRules;
    await this.settings.syncMenuWithCustomPages(this.sortedCustomPages, false);
  }
}

/** アプリ全体で共有する家計簿台帳状態インスタンス */
export const ledgerState = new LedgerState();
