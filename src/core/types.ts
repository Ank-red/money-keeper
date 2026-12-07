/**
 * MoneyKeeper コアデータモデル型定義
 *
 * 外部・手動から取り込んだ生ログ（`RawEvent`）と、
 * 家計簿上の統合済み取引（`Transaction`）を分離する 2 層データモデルを採用する。
 */

/** 口座の種別 */
export type AccountType = "cash" | "bank" | "debit" | "credit" | "emoney";

/** 口座情報 */
export interface Account {
  /** 口座の一意識別子（初期口座は固定 ID を使用） */
  id: string;
  /** 口座名 */
  name: string;
  /** 口座種別 */
  type: AccountType;
  /** 初期残高（円） */
  initialBalance: number;
  /** 表示色（HEX・任意） */
  color?: string;
  /** Material Symbols アイコン名（任意） */
  icon?: string;
  /** 表示順（昇順） */
  sortOrder: number;
  /** アーカイブ済みフラグ */
  archived: boolean;
  /** 作成日時（ISO 8601） */
  createdAt: string;
  /** 更新日時（ISO 8601） */
  updatedAt: string;
}

/** カテゴリの収支区分 */
export type CategoryKind = "expense" | "income";

/** 取引カテゴリ */
export interface Category {
  /** カテゴリの一意識別子 */
  id: string;
  /** カテゴリ名 */
  name: string;
  /** 支出 / 収入区分 */
  kind: CategoryKind;
  /** 表示色（HEX） */
  color: string;
  /** Material Symbols アイコン名 */
  icon: string;
  /** 表示順（昇順） */
  sortOrder: number;
  /** アーカイブ済みフラグ */
  archived: boolean;
}

/** 生ログの取り込みソース種別 */
export type RawEventSource =
  "manual" | "csv" | "email" | "api" | "felica" | "mobiry" | "legacy_migration";

/**
 * 2 層データモデルの 1 層目：生ログイベント
 *
 * 各種インポーターや手動入力の元データを非破壊で保持する。
 */
export interface RawEvent {
  /** 生ログ ID */
  id: string;
  /** 取り込みソース種別 */
  source: RawEventSource;
  /** 外部ソース固有の重複排除キー（任意） */
  externalId?: string;
  /** 端末への取り込み日時（ISO 8601） */
  importedAt: string;
  /** 発生日（`YYYY-MM-DD`） */
  occurredDate: string;
  /** 元データ上の金額（符号付きまたは絶対値） */
  amount: number;
  /** 元データ上の摘要・説明 */
  description: string;
  /** 元データ上の相手先・加盟店名（任意） */
  payee?: string;
  /** 紐づく口座 ID（特定済みの場合） */
  accountId?: string;
  /** 取り込み元の生ペイロード（JSON シリアライズ可能） */
  payload: Record<string, unknown>;
}

/** 統合済み取引の種別 */
export type TransactionType = "expense" | "income" | "transfer";

/**
 * 2 層データモデルの 2 層目：統合済み取引
 *
 * 残高計算や月次集計の正本として扱う。金額は常に 0 以上の正数で保持する。
 */
export interface Transaction {
  /** 取引 ID */
  id: string;
  /** 取引日（`YYYY-MM-DD`） */
  date: string;
  /** 取引種別（支出 / 収入 / 口座間振替） */
  type: TransactionType;
  /** 取引金額（0 以上の正数・円） */
  amount: number;
  /** 主口座 ID（支出元 / 収入先 / 振替元） */
  accountId: string;
  /** 振替先口座 ID（`type === "transfer"` の場合に使用） */
  toAccountId?: string;
  /** カテゴリ ID（任意・振替では通常未設定） */
  categoryId?: string;
  /** 支出先 / 入金元 */
  payee: string;
  /** メモ・説明 */
  description: string;
  /** 統合元となった生ログ ID 一覧 */
  rawEventIds: string[];
  /** 作成日時（ISO 8601） */
  createdAt: string;
  /** 更新日時（ISO 8601） */
  updatedAt: string;
}

/** 予算定義 */
export interface Budget {
  /** 予算 ID */
  id: string;
  /** 対象カテゴリ ID（未設定の場合は全体支出予算） */
  categoryId?: string;
  /** 対象年月（`YYYY-MM`・未設定の場合は毎月共通の既定予算） */
  yearMonth?: string;
  /** 予算上限額（円） */
  limitAmount: number;
}

/** テーマモード設定値 */
export type ThemeModeSetting = "auto" | "light" | "dark";

/** 動き軽減設定値 */
export type ReducedMotionSetting = "auto" | "on" | "off";

/** アプリ設定（Dexie のシングルトンレコード） */
export interface AppSettings {
  /** シングルトン固定 ID（`"default"`） */
  id: "default";
  /** ユーザーテーマのシードカラー（HEX） */
  themeColor: string;
  /** テーマモード設定 */
  themeMode: ThemeModeSetting;
  /** 動き軽減設定 */
  reducedMotion: ReducedMotionSetting;
  /** ダッシュボードカードの並び順 */
  dashboardOrder: string[];
  /** 更新日時（ISO 8601） */
  updatedAt: string;
}

/** 口座ごとの現在残高および内訳サマリ */
export interface AccountBalanceSummary {
  accountId: string;
  accountName: string;
  accountType: AccountType;
  archived: boolean;
  initialBalance: number;
  incomeTotal: number;
  expenseTotal: number;
  transferInTotal: number;
  transferOutTotal: number;
  currentBalance: number;
}

/** 月次収支サマリ */
export interface MonthlySummary {
  /** 対象年月（`YYYY-MM`） */
  yearMonth: string;
  /** 月間総収入（振替を除く） */
  incomeTotal: number;
  /** 月間総支出（振替を除く） */
  expenseTotal: number;
  /** 収支差額（総収入 - 総支出） */
  netAmount: number;
  /** 月間の口座間振替総額 */
  transferTotal: number;
  /** 対象月の総取引件数 */
  transactionCount: number;
}

/** カテゴリ別支出集計結果 */
export interface CategoryExpenseSummary {
  /** カテゴリ ID（未分類は `"uncategorized"`） */
  categoryId: string;
  /** カテゴリ表示名 */
  categoryName: string;
  /** カテゴリ色 */
  color: string;
  /** カテゴリアイコン */
  icon: string;
  /** 支出合計額 */
  amount: number;
  /** 全体支出に対する構成比（0〜100・小数第 1 位丸め） */
  percentage: number;
  /** 取引件数 */
  transactionCount: number;
}

/** 予算消化率の算出結果 */
export interface BudgetProgress {
  budgetId: string;
  categoryId?: string;
  yearMonth?: string;
  limitAmount: number;
  spentAmount: number;
  remainingAmount: number;
  /** 消化率（0.0〜、超過時は 1.0 を超える） */
  usageRate: number;
  /** 消化率のパーセント表記（小数第 1 位丸め） */
  usagePercent: number;
  /** 予算上限を超過しているか */
  isOverBudget: boolean;
}

/** 初期口座の固定 ID 定数 */
export const DEFAULT_ACCOUNT_IDS = {
  cash: "acc-cash",
  bankMain: "acc-bank-main",
  emoney: "acc-emoney",
  credit: "acc-credit",
} as const;

/** 初期カテゴリの固定 ID 定数 */
export const DEFAULT_CATEGORY_IDS = {
  expenseFood: "cat-exp-food",
  expenseDaily: "cat-exp-daily",
  expenseTransport: "cat-exp-transport",
  expenseUtility: "cat-exp-utility",
  expenseHousing: "cat-exp-housing",
  expenseHobby: "cat-exp-hobby",
  expenseMedical: "cat-exp-medical",
  expenseOther: "cat-exp-other",
  incomeSalary: "cat-inc-salary",
  incomeSide: "cat-inc-side",
  incomeOther: "cat-inc-other",
} as const;

/** 未分類カテゴリ用の固定 ID */
export const UNCATEGORIZED_CATEGORY_ID = "uncategorized";

/** アプリ設定の固定シングルトン ID */
export const DEFAULT_SETTINGS_ID = "default" as const;

/** 既定のテーマカラー */
export const DEFAULT_THEME_COLOR = "#804040";

/** 既定のダッシュボードカード並び順 */
export const DEFAULT_DASHBOARD_ORDER: readonly string[] = [
  "summary",
  "categories",
  "balances",
  "recent",
];
