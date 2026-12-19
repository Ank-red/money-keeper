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
} from "../core/backup.ts";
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
import {
  db,
  initializeDatabase,
  type MoneyKeeperDatabase,
} from "../core/db.ts";
import type {
  AccountMappingDraft,
  CategoryMappingDraft,
} from "../core/importMapping.ts";
import {
  type ActiveImportedRawEventKeys,
  collectActiveImportedRawEventKeys,
  type ImportReconcilePreview,
  previewRawEventImport,
  type ReconcileOptions,
} from "../core/reconciler.ts";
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
import {
  deleteAccountCategoryOp,
  deleteAccountOp,
  deleteBudgetOp,
  deleteCustomPageOp,
  ensureCategoryByNameSpecOp,
  type LedgerEntityOpsContext,
  moveAccountOp,
  moveCategoryOp,
  saveAccountCategoryOp,
  saveAccountOp,
  saveBudgetOp,
  saveCategoryOp,
  saveCustomPageOp,
  toggleAccountArchivedOp,
  toggleCategoryArchivedOp,
} from "./ledgerEntityOps.ts";
import {
  buildOrderedCategoriesByKind,
  compareTransactionsDesc,
  getCurrentYearMonth,
  type LedgerStateOptions,
  type ManualTransactionInput,
  safeDeepClone,
  type SaveAccountCategoryInput,
  type SaveAccountInput,
  type SaveBudgetInput,
  type SaveCategoryInput,
  type SaveCustomPageInput,
} from "./ledgerHelpers.svelte.ts";
import {
  commitConnectorResultOp,
  commitImportedRawEventsOp,
  commitMappedConnectorResultOp,
  type LedgerImportOpsContext,
} from "./ledgerImportOps.ts";
import {
  addManualTransactionOp,
  deleteTransactionOp,
  getRawEventsForTransactionOp,
  type LedgerTransactionOpsContext,
  mergeTransactionsByIdsOp,
  quickUpdateTransactionOp,
  reconcileExistingTransactionsOp,
  splitTransactionByIdOp,
  updateTransactionOp,
} from "./ledgerTransactionOps.ts";
import { type SettingsState, settingsState } from "./settingsState.svelte.ts";

export {
  type LedgerStateOptions,
  type ManualTransactionInput,
  reorderAccountList,
  safeDeepClone,
  type SaveAccountCategoryInput,
  type SaveAccountInput,
  type SaveBudgetInput,
  type SaveCategoryInput,
  type SaveCustomPageInput,
} from "./ledgerHelpers.svelte.ts";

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
  private getOpsContext(): LedgerTransactionOpsContext &
    LedgerImportOpsContext &
    LedgerEntityOpsContext {
    const self = this;
    return {
      database: this.database,
      settings: this.settings,
      get accounts() {
        return self.accounts;
      },
      set accounts(v) {
        self.accounts = v;
      },
      get sortedAccounts() {
        return self.sortedAccounts;
      },
      get accountCategories() {
        return self.accountCategories;
      },
      set accountCategories(v) {
        self.accountCategories = v;
      },
      get accountCategoriesById() {
        return self.accountCategoriesById;
      },
      get sortedAccountCategories() {
        return self.sortedAccountCategories;
      },
      get categories() {
        return self.categories;
      },
      set categories(v) {
        self.categories = v;
      },
      get sortedCategories() {
        return self.sortedCategories;
      },
      get rawEvents() {
        return self.rawEvents;
      },
      set rawEvents(v) {
        self.rawEvents = v;
      },
      get rawEventsById() {
        return self.rawEventsById;
      },
      get transactions() {
        return self.transactions;
      },
      set transactions(v) {
        self.transactions = v;
      },
      get transactionsById() {
        return self.transactionsById;
      },
      get budgets() {
        return self.budgets;
      },
      set budgets(v) {
        self.budgets = v;
      },
      get customPages() {
        return self.customPages;
      },
      set customPages(v) {
        self.customPages = v;
      },
      get sortedCustomPages() {
        return self.sortedCustomPages;
      },
      get importMappingRules() {
        return self.importMappingRules;
      },
      set importMappingRules(v) {
        self.importMappingRules = v;
      },
      saveAccount: (input) => self.saveAccount(input),
      saveCategory: (input) => self.saveCategory(input),
      refresh: () => self.refresh(),
    };
  }

  async addManualTransaction(
    input: ManualTransactionInput,
  ): Promise<Transaction> {
    return addManualTransactionOp(this.getOpsContext(), input);
  }

  async updateTransaction(
    transactionId: string,
    input: ManualTransactionInput,
  ): Promise<Transaction> {
    return updateTransactionOp(this.getOpsContext(), transactionId, input);
  }

  async quickUpdateTransaction(
    transactionId: string,
    patch: { categoryId?: string; description?: string },
  ): Promise<Transaction> {
    return quickUpdateTransactionOp(this.getOpsContext(), transactionId, patch);
  }

  async deleteTransaction(transactionId: string): Promise<void> {
    return deleteTransactionOp(this.getOpsContext(), transactionId);
  }

  getRawEventsForTransaction(tx: Transaction): RawEvent[] {
    return getRawEventsForTransactionOp(this.getOpsContext(), tx);
  }

  async splitTransactionById(transactionId: string): Promise<Transaction[]> {
    return splitTransactionByIdOp(this.getOpsContext(), transactionId);
  }

  async mergeTransactionsByIds(
    transactionIds: readonly string[],
    asTransfer: boolean = false,
  ): Promise<Transaction> {
    return mergeTransactionsByIdsOp(
      this.getOpsContext(),
      transactionIds,
      asTransfer,
    );
  }

  async reconcileExistingTransactions(): Promise<{
    duplicatesMergedCount: number;
    transferChainsMergedCount: number;
  }> {
    return reconcileExistingTransactionsOp(this.getOpsContext());
  }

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
    return commitImportedRawEventsOp(
      this.getOpsContext(),
      incomingRawEvents,
      options,
    );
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
    return commitMappedConnectorResultOp(this.getOpsContext(), result, options);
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
    return commitConnectorResultOp(this.getOpsContext(), result, options);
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

  // ===========================================================================
  // 口座カテゴリ管理 CRUD
  // ===========================================================================

  async saveAccountCategory(
    input: SaveAccountCategoryInput,
  ): Promise<AccountCategory> {
    return saveAccountCategoryOp(this.getOpsContext(), input);
  }

  async deleteAccountCategory(
    categoryId: string,
  ): Promise<{ deleted: boolean; reason?: string }> {
    return deleteAccountCategoryOp(this.getOpsContext(), categoryId);
  }

  async saveAccount(input: SaveAccountInput): Promise<Account> {
    return saveAccountOp(this.getOpsContext(), input);
  }

  async moveAccount(
    accountId: string,
    direction: "up" | "down",
    options: { visibleOnly?: boolean } = {},
  ): Promise<void> {
    return moveAccountOp(this.getOpsContext(), accountId, direction, options);
  }

  async toggleAccountArchived(accountId: string): Promise<void> {
    return toggleAccountArchivedOp(this.getOpsContext(), accountId);
  }

  async deleteAccount(
    accountId: string,
  ): Promise<{ deleted: boolean; reason?: string }> {
    return deleteAccountOp(this.getOpsContext(), accountId);
  }

  async saveCategory(input: SaveCategoryInput): Promise<Category> {
    return saveCategoryOp(this.getOpsContext(), input);
  }

  async ensureCategoryByNameSpec(
    nameSpec: string,
    kind: CategoryKind,
    options: { parentId?: string | null; color?: string; icon?: string } = {},
  ): Promise<Category> {
    return ensureCategoryByNameSpecOp(
      this.getOpsContext(),
      nameSpec,
      kind,
      options,
    );
  }

  async moveCategory(
    categoryId: string,
    direction: "up" | "down",
  ): Promise<void> {
    return moveCategoryOp(this.getOpsContext(), categoryId, direction);
  }

  async toggleCategoryArchived(categoryId: string): Promise<void> {
    return toggleCategoryArchivedOp(this.getOpsContext(), categoryId);
  }

  async saveBudget(input: SaveBudgetInput): Promise<Budget> {
    return saveBudgetOp(this.getOpsContext(), input);
  }

  async deleteBudget(budgetId: string): Promise<void> {
    return deleteBudgetOp(this.getOpsContext(), budgetId);
  }

  async saveCustomPage(input: SaveCustomPageInput): Promise<CustomPage> {
    return saveCustomPageOp(this.getOpsContext(), input);
  }

  async deleteCustomPage(pageId: string): Promise<void> {
    return deleteCustomPageOp(this.getOpsContext(), pageId);
  }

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
    return buildOrderedCategoriesByKind(
      this.sortedCategories,
      this.categoriesById,
      kind,
      options.includeArchived ?? false,
      formatCategoryDisplayName,
    );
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
