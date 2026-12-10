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
  calculateTotalAssets,
} from "../core/balance";
import {
  type ConnectorImportSummary,
  type ConnectorResult,
  filterMissingSuggestedAccounts,
  filterMissingSuggestedCategories,
} from "../core/connectors/types";
import {
  db,
  initializeDatabase,
  type MoneyKeeperDatabase,
  upsertBudgetRecord,
} from "../core/db";
import {
  type ImportReconcilePreview,
  mergeTransactions,
  previewRawEventImport,
  type ReconcileOptions,
  reconcileTransactions,
  splitTransaction,
} from "../core/reconciler";
import type {
  Account,
  AccountBalanceSummary,
  AccountType,
  Budget,
  BudgetProgress,
  Category,
  CategoryExpenseSummary,
  CategoryKind,
  CustomPage,
  DailyCashflowSummary,
  DashboardWidgetConfig,
  MonthlySummary,
  RawEvent,
  Transaction,
  TransactionType,
} from "../core/types";
import { type SettingsState, settingsState } from "./settingsState.svelte";

/** 手動取引登録・編集の入力パラメータ */
export interface ManualTransactionInput {
  date: string;
  type: TransactionType;
  amount: number;
  accountId: string;
  toAccountId?: string;
  categoryId?: string;
  payee: string;
  description: string;
}

/** 口座作成・編集の入力パラメータ */
export interface SaveAccountInput {
  id?: string;
  name: string;
  type: AccountType;
  initialBalance: number;
  color?: string;
  icon?: string;
  archived?: boolean;
}

/** カテゴリ作成・編集の入力パラメータ */
export interface SaveCategoryInput {
  id?: string;
  name: string;
  kind: CategoryKind;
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

/** ウィジェット作成・編集の入力パラメータ */
export interface SaveWidgetInput {
  id?: string;
  type: DashboardWidgetConfig["type"];
  title: string;
  enabled: boolean;
  formula?: string;
  unit?: string;
  budgetId?: string;
  description?: string;
}

/** カスタムページ作成・編集の入力パラメータ */
export interface SaveCustomPageInput {
  id?: string;
  slug: string;
  title: string;
  icon: string;
  markdown: string;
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

  accounts = $state<Account[]>([]);
  categories = $state<Category[]>([]);
  rawEvents = $state<RawEvent[]>([]);
  transactions = $state<Transaction[]>([]);
  budgets = $state<Budget[]>([]);
  dashboardWidgets = $state<DashboardWidgetConfig[]>([]);
  customPages = $state<CustomPage[]>([]);
  selectedYearMonth = $state<string>(getCurrentYearMonth());
  initialized = $state<boolean>(false);
  isLoading = $state<boolean>(false);
  errorMessage = $state<string | null>(null);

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
    calculateAllAccountBalances(this.activeAccounts, this.transactions),
  );

  /** アーカイブ口座を含む全口座の現在残高サマリ */
  readonly allAccountBalances = $derived<AccountBalanceSummary[]>(
    calculateAllAccountBalances(this.sortedAccounts, this.transactions),
  );

  /** 有効口座の総資産額 */
  readonly totalAssets = $derived<number>(
    calculateTotalAssets(this.accountBalances, false),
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
    ),
  );

  /** 数式ウィジェット・カスタムページ向けの集計変数マップ */
  readonly formulaVariables = $derived<Map<string, number>>(
    buildFormulaVariables(
      this.accounts,
      this.transactions,
      this.categories,
      this.selectedYearMonth,
    ),
  );

  /** 新しい順に並んだ全取引一覧 */
  readonly sortedTransactions = $derived<Transaction[]>(
    [...this.transactions].sort(compareTransactionsDesc),
  );

  /** 表示順で並んだ全ウィジェット設定一覧 */
  readonly sortedWidgets = $derived<DashboardWidgetConfig[]>(
    [...this.dashboardWidgets].sort((a, b) => a.sortOrder - b.sortOrder),
  );

  /** 表示有効なウィジェット一覧 */
  readonly enabledWidgets = $derived<DashboardWidgetConfig[]>(
    this.sortedWidgets.filter((widget) => widget.enabled),
  );

  /** 表示順で並んだカスタムページ一覧 */
  readonly sortedCustomPages = $derived<CustomPage[]>(
    [...this.customPages].sort((a, b) => a.sortOrder - b.sortOrder),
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
    const existing = this.transactions.find((tx) => tx.id === transactionId);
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
      updatedAt: now,
    };

    await this.database.transactions.put(safeDeepClone(updated));
    this.transactions = this.transactions.map((tx) =>
      tx.id === transactionId ? updated : tx,
    );
    return updated;
  }

  /**
   * タイムライン等から既存取引のカテゴリ・メモだけを素早く更新する
   */
  async quickUpdateTransaction(
    transactionId: string,
    patch: { categoryId?: string; description?: string },
  ): Promise<Transaction> {
    const existing = this.transactions.find((tx) => tx.id === transactionId);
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
      updatedAt: now,
    };
    await this.database.transactions.put(safeDeepClone(updated));
    this.transactions = this.transactions.map((tx) =>
      tx.id === transactionId ? updated : tx,
    );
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
    const snapshotCategories = safeDeepClone(this.categories);
    const rawMap = new Map(
      this.rawEvents.map((ev) => [ev.id, safeDeepClone(ev)]),
    );

    const result = reconcileTransactions(snapshotTxs, rawMap, {
      accounts: snapshotAccounts,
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
   * インポート対象 `RawEvent` 群をプレビュー確認する（DB は変更しない）
   */
  previewImport(
    incomingRawEvents: readonly RawEvent[],
    options: ReconcileOptions = {},
  ): ImportReconcilePreview {
    return previewRawEventImport(
      safeDeepClone(incomingRawEvents),
      safeDeepClone(this.transactions),
      safeDeepClone(this.rawEvents),
      {
        accounts: safeDeepClone(this.accounts),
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
        categories: safeDeepClone(this.categories),
        ...options,
      },
    );

    await this.database.transaction(
      "rw",
      [this.database.rawEvents, this.database.transactions],
      async () => {
        if (preview.acceptedRawEvents.length > 0) {
          await this.database.rawEvents.bulkPut(
            safeDeepClone(preview.acceptedRawEvents),
          );
        }
        if (preview.transactionIdsToRemove.length > 0) {
          await this.database.transactions.bulkDelete(
            preview.transactionIdsToRemove,
          );
        }
        const upsertList = [
          ...preview.transactionsToUpdate,
          ...preview.transactionsToCreate,
        ];
        if (upsertList.length > 0) {
          await this.database.transactions.bulkPut(safeDeepClone(upsertList));
        }
      },
    );

    await this.loadAllTables();
    return preview;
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
          type: acc.type,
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

    const record: Account = existing
      ? {
          ...safeDeepClone(existing),
          name: trimmedName,
          type: input.type,
          initialBalance: Math.round(input.initialBalance),
          color: input.color?.trim() || undefined,
          icon: input.icon?.trim() || existing.icon,
          archived: input.archived ?? existing.archived,
          updatedAt: now,
        }
      : {
          id: crypto.randomUUID(),
          name: trimmedName,
          type: input.type,
          initialBalance: Math.round(input.initialBalance),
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

    const record: Category = existing
      ? {
          ...safeDeepClone(existing),
          name: trimmedName,
          kind: input.kind,
          color: input.color,
          icon: input.icon.trim() || existing.icon,
          archived: input.archived ?? existing.archived,
        }
      : {
          id: crypto.randomUUID(),
          name: trimmedName,
          kind: input.kind,
          color: input.color || "#90a4ae",
          icon: input.icon.trim() || "category",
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
  // ダッシュボードウィジェット管理 CRUD
  // ===========================================================================

  /** ウィジェットを追加または更新し Dexie へ永続化する */
  async saveDashboardWidget(
    input: SaveWidgetInput,
  ): Promise<DashboardWidgetConfig> {
    const trimmedTitle = input.title.trim();
    if (!trimmedTitle) {
      throw new Error("ウィジェットタイトルを入力してください。");
    }
    const existing = input.id
      ? this.dashboardWidgets.find((w) => w.id === input.id)
      : undefined;

    const record: DashboardWidgetConfig = existing
      ? {
          ...safeDeepClone(existing),
          type: input.type,
          title: trimmedTitle,
          enabled: input.enabled,
          formula: input.formula?.trim() || undefined,
          unit: input.unit?.trim() || undefined,
          budgetId: input.budgetId || undefined,
          description: input.description?.trim() || undefined,
        }
      : {
          id: crypto.randomUUID(),
          type: input.type,
          title: trimmedTitle,
          sortOrder:
            this.dashboardWidgets.reduce(
              (max, w) => Math.max(max, w.sortOrder),
              -1,
            ) + 1,
          enabled: input.enabled,
          formula: input.formula?.trim() || undefined,
          unit: input.unit?.trim() || undefined,
          budgetId: input.budgetId || undefined,
          description: input.description?.trim() || undefined,
        };

    await this.database.dashboardWidgets.put(safeDeepClone(record));
    if (existing) {
      this.dashboardWidgets = this.dashboardWidgets.map((w) =>
        w.id === record.id ? record : w,
      );
    } else {
      this.dashboardWidgets = [...this.dashboardWidgets, record];
    }
    return record;
  }

  /** ウィジェットを削除する */
  async deleteDashboardWidget(widgetId: string): Promise<void> {
    await this.database.dashboardWidgets.delete(widgetId);
    this.dashboardWidgets = this.dashboardWidgets.filter(
      (w) => w.id !== widgetId,
    );
  }

  /** ウィジェットの並び順を更新して永続化する */
  async reorderDashboardWidgets(orderedIds: readonly string[]): Promise<void> {
    const byId = new Map(
      this.dashboardWidgets.map((w) => [w.id, safeDeepClone(w)]),
    );
    const reordered: DashboardWidgetConfig[] = [];

    for (const id of orderedIds) {
      const widget = byId.get(id);
      if (widget) {
        reordered.push({ ...widget, sortOrder: reordered.length });
        byId.delete(id);
      }
    }
    for (const remaining of byId.values()) {
      reordered.push({ ...remaining, sortOrder: reordered.length });
    }

    await this.database.dashboardWidgets.bulkPut(safeDeepClone(reordered));
    this.dashboardWidgets = reordered;
    await this.settings.setDashboardOrder(reordered.map((w) => w.id));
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
          markdown: input.markdown,
          updatedAt: now,
        }
      : {
          id: crypto.randomUUID(),
          slug: cleanSlug,
          title,
          icon: input.icon.trim() || "article",
          markdown: input.markdown,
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
    return record;
  }

  /** カスタムページを削除する */
  async deleteCustomPage(pageId: string): Promise<void> {
    await this.database.customPages.delete(pageId);
    this.customPages = this.customPages.filter((p) => p.id !== pageId);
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

  /** カテゴリ ID からオブジェクトを取得する */
  getCategory(categoryId?: string): Category | undefined {
    if (!categoryId) {
      return undefined;
    }
    return this.categories.find((category) => category.id === categoryId);
  }

  private async loadAllTables(): Promise<void> {
    const [
      accounts,
      categories,
      rawEvents,
      transactions,
      budgets,
      dashboardWidgets,
      customPages,
    ] = await Promise.all([
      this.database.accounts.orderBy("sortOrder").toArray(),
      this.database.categories.orderBy("sortOrder").toArray(),
      this.database.rawEvents.toArray(),
      this.database.transactions.toArray(),
      this.database.budgets.toArray(),
      this.database.dashboardWidgets.orderBy("sortOrder").toArray(),
      this.database.customPages.orderBy("sortOrder").toArray(),
    ]);
    this.accounts = accounts;
    this.categories = categories;
    this.rawEvents = rawEvents;
    this.transactions = transactions;
    this.budgets = budgets;
    this.dashboardWidgets = dashboardWidgets;
    this.customPages = customPages;
  }
}

/** アプリ全体で共有する家計簿台帳状態インスタンス */
export const ledgerState = new LedgerState();
