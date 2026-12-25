/** 家計簿台帳の状態管理（Svelte 5 Runes） */

import type { BackupSummaryCounts } from "../core/backup.ts";
import { exportDatabaseBackup, importDatabaseBackup } from "../core/backup.ts";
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
} from "../core/balance.ts";
import type {
  ConnectorImportSummary,
  ConnectorResult,
} from "../core/connectorContract.ts";
import type { MoneyKeeperDatabase } from "../core/db.ts";
import { db, initializeDatabase } from "../core/db.ts";
import type {
  AccountMappingDraft,
  CategoryMappingDraft,
} from "../core/importMapping.ts";
import type {
  ManualTransactionInput,
  SaveAccountCategoryInput,
  SaveAccountInput,
  SaveBudgetInput,
  SaveCategoryInput,
  SaveCustomPageInput,
} from "../core/ledgerCatalog.ts";
import {
  buildOrderedCategoriesByKind,
  clonePlainValue,
  compareTransactionsDesc,
  ensureCategoryRecordByNameSpec,
  getCurrentYearMonth,
  persistAccountCategory,
  persistAccountRecord,
  persistBudgetRecord,
  persistCategoryRecord,
  persistCustomPageRecord,
  persistMovedAccounts,
  persistMovedCategories,
  persistToggledAccountArchive,
  persistToggledCategoryArchive,
  removeAccountCategoryRecord,
  removeAccountRecord,
} from "../core/ledgerCatalog.ts";
import {
  commitAutoConnectorImport,
  commitMappedConnectorImport,
  commitRawEventsToDatabase,
} from "../core/ledgerImportService.ts";
import {
  createManualTransactionRecord,
  mergeTransactionRecords,
  quickUpdateTransactionRecord,
  reconcileAllTransactionRecords,
  splitTransactionRecord,
  updateTransactionRecord,
} from "../core/ledgerTransactions.ts";
import { previewRawEventImport } from "../core/reconciler.ts";
import type {
  ActiveImportedRawEventKeys,
  ImportReconcilePreview,
  ReconcileOptions,
} from "../core/reconcilerModel.ts";
import { collectActiveImportedRawEventKeys } from "../core/reconcilerModel.ts";
import type {
  Account,
  AccountBalanceSummary,
  AccountCategory,
  Budget,
  BudgetProgress,
  Category,
  CategoryExpenseSummary,
  CategoryKind,
  CustomPage,
  DailyCashflowSummary,
  ImportMappingRule,
  MonthlySummary,
  RawEvent,
  Transaction,
} from "../core/types.ts";
import { DEFAULT_HOME_PAGE_SLUG } from "../core/types.ts";
import type { SettingsState } from "./settingsState.svelte.ts";
import { settingsState } from "./settingsState.svelte.ts";

/**
 * Svelte 5 `$state` Proxy や任意の JS `Proxy` を渡しても `DataCloneError` を起こさず
 * 安全にプレーン値へディープクローンする
 */
export function safeDeepClone<T>(value: T): T {
  const snapped = $state.snapshot(value);
  return clonePlainValue(snapped) as T;
}

/** LedgerState 生成時のオプショナル依存注入（ユニットテスト差し替え用） */
export interface LedgerStateOptions {
  database?: MoneyKeeperDatabase;
  settings?: SettingsState;
}

/** 家計簿台帳全体のリアクティブ状態と永続化を束ねる状態クラス */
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
    buildFormulaVariables(this.accounts, this.transactions, this.categories, {
      yearMonth: this.selectedYearMonth,
      accountCategories: this.accountCategories,
    }),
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

  /** データベースを初期化し、全マスター・取引データを読み込む */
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

  async addManualTransaction(
    input: ManualTransactionInput,
  ): Promise<Transaction> {
    const res = await createManualTransactionRecord(this.database, this, input);
    this.rawEvents = res.rawEvents;
    this.transactions = res.transactions;
    return res.transaction;
  }

  async updateTransaction(
    transactionId: string,
    input: ManualTransactionInput,
  ): Promise<Transaction> {
    const res = await updateTransactionRecord(
      this.database,
      this,
      transactionId,
      input,
    );
    this.transactions = res.transactions;
    return res.transaction;
  }

  async quickUpdateTransaction(
    transactionId: string,
    patch: { categoryId?: string; description?: string },
  ): Promise<Transaction> {
    const res = await quickUpdateTransactionRecord(
      this.database,
      this,
      transactionId,
      patch,
    );
    this.transactions = res.transactions;
    return res.transaction;
  }

  async deleteTransaction(transactionId: string): Promise<void> {
    await this.database.transactions.delete(transactionId);
    this.transactions = this.transactions.filter(
      (tx) => tx.id !== transactionId,
    );
  }

  getRawEventsForTransaction(tx: Transaction): RawEvent[] {
    return tx.rawEventIds
      .map((id) => this.rawEventsById.get(id))
      .filter((ev): ev is RawEvent => ev !== undefined);
  }

  async splitTransactionById(transactionId: string): Promise<Transaction[]> {
    const res = await splitTransactionRecord(
      this.database,
      this,
      transactionId,
    );
    this.transactions = res.transactions;
    return res.splitted;
  }

  async mergeTransactionsByIds(
    transactionIds: readonly string[],
    asTransfer: boolean = false,
  ): Promise<Transaction> {
    const res = await mergeTransactionRecords(
      this.database,
      this.transactions,
      transactionIds,
      asTransfer,
    );
    this.transactions = res.transactions;
    return res.merged;
  }

  async reconcileExistingTransactions(): Promise<{
    duplicatesMergedCount: number;
    transferChainsMergedCount: number;
  }> {
    const res = await reconcileAllTransactionRecords(this.database, this);
    this.transactions = res.transactions;
    return {
      duplicatesMergedCount: res.duplicatesMergedCount,
      transferChainsMergedCount: res.transferChainsMergedCount,
    };
  }

  getActiveImportedRawEventKeys(): ActiveImportedRawEventKeys {
    return collectActiveImportedRawEventKeys(this.transactions, this.rawEvents);
  }

  /** インポート対象 `RawEvent` 群をプレビュー確認する（DB は変更しない） */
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

  /** 外部/ファイルインポート由来の `RawEvent` 群を名寄せ付きで Dexie へ一括保存する */
  async commitImportedRawEvents(
    incomingRawEvents: readonly RawEvent[],
    options: ReconcileOptions = {},
  ): Promise<ImportReconcilePreview> {
    const res = await commitRawEventsToDatabase(
      this.database,
      this,
      incomingRawEvents,
      options,
    );
    this.rawEvents = res.rawEvents;
    this.transactions = res.transactions;
    return res.preview;
  }

  async commitMappedConnectorResult(
    result: ConnectorResult,
    options: {
      accountDrafts: readonly AccountMappingDraft[];
      categoryDrafts: readonly CategoryMappingDraft[];
      defaultAccountId?: string | null;
      selectedEventIds?: ReadonlySet<string>;
    },
  ): Promise<ConnectorImportSummary> {
    const res = await commitMappedConnectorImport(
      this.database,
      this,
      result,
      options,
    );
    this.accounts = res.accounts;
    this.categories = res.categories;
    this.importMappingRules = res.importMappingRules;
    this.rawEvents = res.rawEvents;
    this.transactions = res.transactions;
    return res.summary;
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

  /** コネクター出力結果を未登録口座・カテゴリーの自動補完込みで取り込む */
  async commitConnectorResult(
    result: ConnectorResult,
    options: {
      defaultAccountId?: string;
      autoCreateMissing?: boolean;
      selectedEventIds?: ReadonlySet<string>;
    } = {},
  ): Promise<ConnectorImportSummary> {
    const res = await commitAutoConnectorImport(
      this.database,
      this,
      result,
      options,
    );
    this.accounts = res.accounts;
    this.categories = res.categories;
    this.rawEvents = res.rawEvents;
    this.transactions = res.transactions;
    return res.summary;
  }

  /** 取引・生ログの全データを削除して初期化する（口座・カテゴリ・設定は保持） */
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

  async saveAccountCategory(
    input: SaveAccountCategoryInput,
  ): Promise<AccountCategory> {
    const res = await persistAccountCategory(
      this.database,
      this.accountCategories,
      input,
    );
    this.accountCategories = res.accountCategories;
    return res.record;
  }

  async deleteAccountCategory(
    categoryId: string,
  ): Promise<{ deleted: boolean; reason?: string }> {
    const res = await removeAccountCategoryRecord(
      this.database,
      this,
      categoryId,
    );
    if (res.deleted) this.accountCategories = res.accountCategories;
    return { deleted: res.deleted, reason: res.reason };
  }

  async saveAccount(input: SaveAccountInput): Promise<Account> {
    const res = await persistAccountRecord(this.database, this, input);
    this.accounts = res.accounts;
    return res.record;
  }

  async moveAccount(
    accountId: string,
    direction: "up" | "down",
    options: { visibleOnly?: boolean } = {},
  ): Promise<void> {
    const updated = await persistMovedAccounts(
      this.database,
      this.sortedAccounts,
      accountId,
      { direction, visibleOnly: options.visibleOnly },
    );
    if (updated) this.accounts = updated;
  }

  async toggleAccountArchived(accountId: string): Promise<void> {
    const updated = await persistToggledAccountArchive(
      this.database,
      this.accounts,
      accountId,
    );
    if (updated) this.accounts = updated;
  }

  async deleteAccount(
    accountId: string,
  ): Promise<{ deleted: boolean; reason?: string }> {
    const res = await removeAccountRecord(this.database, this, accountId);
    if (res.deleted) this.accounts = res.accounts;
    return { deleted: res.deleted, reason: res.reason };
  }

  async saveCategory(input: SaveCategoryInput): Promise<Category> {
    const res = await persistCategoryRecord(
      this.database,
      this.categories,
      input,
    );
    this.categories = res.categories;
    return res.record;
  }

  async ensureCategoryByNameSpec(
    nameSpec: string,
    kind: CategoryKind,
    options: { parentId?: string | null; color?: string; icon?: string } = {},
  ): Promise<Category> {
    const res = await ensureCategoryRecordByNameSpec(
      this.database,
      this.categories,
      nameSpec,
      { kind, ...options },
    );
    this.categories = res.categories;
    return res.category;
  }

  async moveCategory(
    categoryId: string,
    direction: "up" | "down",
  ): Promise<void> {
    const updated = await persistMovedCategories(
      this.database,
      this,
      categoryId,
      direction,
    );
    if (updated) this.categories = updated;
  }

  async toggleCategoryArchived(categoryId: string): Promise<void> {
    const updated = await persistToggledCategoryArchive(
      this.database,
      this.categories,
      categoryId,
    );
    if (updated) this.categories = updated;
  }

  async saveBudget(input: SaveBudgetInput): Promise<Budget> {
    const res = await persistBudgetRecord(this.database, this.budgets, input);
    this.budgets = res.budgets;
    return res.saved;
  }

  async deleteBudget(budgetId: string): Promise<void> {
    await this.database.budgets.delete(budgetId);
    this.budgets = this.budgets.filter((b) => b.id !== budgetId);
  }

  async saveCustomPage(input: SaveCustomPageInput): Promise<CustomPage> {
    const res = await persistCustomPageRecord(
      this.database,
      this.customPages,
      input,
    );
    this.customPages = res.customPages;
    await this.settings.syncMenuWithCustomPages(this.sortedCustomPages, true);
    return res.record;
  }

  async deleteCustomPage(pageId: string): Promise<void> {
    await this.database.customPages.delete(pageId);
    this.customPages = this.customPages.filter((p) => p.id !== pageId);
    await this.settings.syncMenuWithCustomPages(this.sortedCustomPages, true);
  }

  /** 全テーブルデータを JSON バックアップ文字列として出力する */
  async exportBackupJson(): Promise<string> {
    return exportDatabaseBackup(this.database);
  }

  /** JSON バックアップ文字列から全テーブルをアトミックに復元し、状態を再同期する */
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
    if (accountId === null) return "口座なし";
    if (!accountId) return "未設定";
    return this.accountsById.get(accountId)?.name ?? "不明";
  }

  /** 口座カテゴリ ID からオブジェクトを取得する（O(1) Map ルックアップ） */
  getAccountCategory(categoryId?: string): AccountCategory | undefined {
    return categoryId ? this.accountCategoriesById.get(categoryId) : undefined;
  }

  /** カテゴリ ID から表示名（小カテゴリは `親 / 子`）を取得する */
  getCategoryName(categoryId?: string): string {
    const cat = categoryId ? this.categoriesById.get(categoryId) : undefined;
    return cat ? formatCategoryDisplayName(cat, this.categoriesById) : "未分類";
  }

  /** 親カテゴリ→配下小カテゴリの順に整列した有効カテゴリ一覧を返す（`<select>` 用） */
  getOrderedCategoriesByKind(
    kind: CategoryKind,
    options: { includeArchived?: boolean } = {},
  ): Array<{ category: Category; depth: 0 | 1; label: string }> {
    return buildOrderedCategoriesByKind(
      this.sortedCategories,
      this.categoriesById,
      kind,
      {
        includeArchived: options.includeArchived ?? false,
        formatName: formatCategoryDisplayName,
      },
    );
  }

  /** カテゴリ ID からオブジェクトを取得する（O(1) Map ルックアップ） */
  getCategory(categoryId?: string): Category | undefined {
    return categoryId ? this.categoriesById.get(categoryId) : undefined;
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
