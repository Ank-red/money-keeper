/**
 * MoneyKeeper コアデータモデル型定義
 *
 * 外部・手動から取り込んだ生ログ（`RawEvent`）と、 家計簿上の統合済み取引（`Transaction`）を分離する 2 層データモデルを採用する。
 */

/** 口座の連動ルール種別 */
export type AccountLinkBehavior = "none" | "merge_detail" | "auto_transfer";

/** 口座カテゴリ・取引カテゴリ・口座の共通識別子および表示属性 */
export interface NamedEntityBase {
  /** エンティティの一意識別子 */
  id: string;
  /** 表示名 */
  name: string;
  /** 表示順（昇順） */
  sortOrder: number;
}

/** アイコン必須の表示エンティティ基底（`AccountCategory` / `Category`） */
export interface StyledEntityBase extends NamedEntityBase {
  /** Material Symbols アイコン名 */
  icon: string;
}

/** カスタム可能な口座カテゴリ（残高表示・総資産・使える残高の扱いを宣言） */
export interface AccountCategory extends StyledEntityBase {
  /** 口座一覧・残高ウィジェット・個別残高数式で残高を表示するか */
  showBalance: boolean;
  /** 総資産（総残高）に含めるか */
  includeInTotalAssets: boolean;
  /** 生活費・やりくり用の「使える残高」に含めるか */
  includeInSpendable: boolean;
}

/** 口座情報 */
export interface Account extends NamedEntityBase {
  /** 所属する口座カテゴリ ID（`AccountCategory.id`） */
  categoryId: string;
  /** 連動先の親口座 ID（例: デビットカード → 銀行口座） */
  linkedAccountId?: string | null;
  /** 連動先口座との自動統合ルール */
  linkBehavior: AccountLinkBehavior;
  /** 初期残高（円） */
  initialBalance: number;
  /** 表示色（HEX・任意） */
  color?: string;
  /** Material Symbols アイコン名（任意） */
  icon?: string;
  /** アーカイブ済みフラグ */
  archived: boolean;
  /** 作成日時（ISO 8601） */
  createdAt: string;
  /** 更新日時（ISO 8601） */
  updatedAt: string;
}

/** カテゴリの収支区分 */
export type CategoryKind = "expense" | "income";

/** 取引カテゴリ（親子階層対応） */
export interface Category extends StyledEntityBase {
  /** 支出 / 収入区分 */
  kind: CategoryKind;
  /** 親カテゴリ ID（設定されている場合は小カテゴリ） */
  parentId?: string | null;
  /** 表示色（HEX） */
  color: string;
  /** アーカイブ済みフラグ */
  archived: boolean;
}

/** 生ログの取り込みソース種別 */
export type RawEventSource =
  | "manual"
  | "moneyforward-csv"
  | "csv"
  | "email"
  | "api"
  | "octopus"
  | "felica"
  | "ocr"
  | "mobiry";

/** 生ログイベントの標準ペイロード項目（インポーター・名寄せエンジン間の共通キー） */
export interface RawEventPayload {
  /** 取引種別ヒント */
  type?: string;
  /** 振替フラグ（Money Forward CSV 等） */
  isTransfer?: boolean;
  /** 振替推定ヒント */
  isTransferHint?: boolean;
  /** 計算対象フラグ（`false` の場合は集計除外） */
  isCalculationTarget?: boolean;
  /** 元データ上の口座名ヒント */
  accountNameHint?: string;
  /** 元データ上の大項目名 */
  majorCategory?: string;
  /** 元データ上の中項目名 */
  minorCategory?: string;
  /** 正規化前の中項目名 */
  rawMinorCategory?: string;
  /** カテゴリ推定ヒント */
  categoryHint?: string;
  /** 解決済みカテゴリ ID */
  categoryId?: string;
  /** マッピング適用済みカテゴリ ID */
  mappedCategoryId?: string;
  /** 振替先口座 ID */
  toAccountId?: string | null;
  /** その他のソース固有メタデータ */
  [key: string]: unknown;
}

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
  /** 外部ソース固有の重複排除キー（手入力等は `null`） */
  externalId: string | null;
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
  /** 紐づく口座 ID（特定済みの場合、`null` は明示的な「口座なし」枠） */
  accountId?: string | null;
  /** 取り込み元の生ペイロード（JSON シリアライズ可能） */
  payload: RawEventPayload;
}

/** 統合済み取引の種別 */
export type TransactionType = "expense" | "income" | "transfer";

/** 名寄せ統合の由来種別 */
export type ReconciliationKind = "transfer_chain" | "duplicate" | "manual";

/** 名寄せ統合の補助メタ情報 */
export interface TransactionReconciliationMeta {
  /** 資金移動の経由口座名一覧（例: `["メイン銀行", "デビットカード"]`） */
  viaAccounts?: string[];
  /** Amazon 割引・ポイント相殺前の商品合計額 */
  originalAmount?: number;
  /** Amazon 割引・ポイント等による相殺合計額 */
  discountAmount?: number;
  /** 統合エンジンが適用した統合パターン */
  pattern?:
    | "transfer_pair"
    | "debit_chain"
    | "transfer_multi_hop"
    | "single_transfer"
    | "amazon_discount"
    | "duplicate"
    | "manual";
}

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
  /** 主口座 ID（支出元 / 収入先 / 振替元、`null` は「口座なし」枠） */
  accountId: string | null;
  /** 振替先口座 ID（`type === "transfer"` の場合に使用） */
  toAccountId?: string | null;
  /** カテゴリ ID（任意・振替では通常未設定） */
  categoryId?: string;
  /** 中項目・サブ分類（大項目と異なる場合のみ保持） */
  subCategory?: string;
  /** 支出先 / 入金元 */
  payee: string;
  /** メモ・説明 */
  description: string;
  /** 統合元となった生ログ ID 一覧 */
  rawEventIds: string[];
  /** 名寄せエンジンによる統合種別（任意） */
  reconciliationKind?: ReconciliationKind;
  /** 名寄せ統合の補助メタ情報（経由口座・割引相殺額等） */
  reconciliationMeta?: TransactionReconciliationMeta;
  /** 収支・予算集計から除外するフラグ（CSV の `計算対象=0` 等） */
  excludeFromSummary?: boolean;
  /** ユーザーが手動編集済みか（再インポート時の上書き保護用） */
  userEdited?: boolean;
  /** 手動解除後に自動名寄せ対象から除外するフラグ（任意） */
  skipAutoReconcile?: boolean;
  /** 作成日時（ISO 8601） */
  createdAt: string;
  /** 更新日時（ISO 8601） */
  updatedAt: string;
}

/** CSV 口座マッピングの割り当て方式 */
export type AccountMappingAction = "create" | "merge" | "unlinked";

/** CSV カテゴリマッピングの割り当て方式 */
export type CategoryMappingAction = "merge" | "custom_name" | "uncategorized";

/** 口座・カテゴリマッピング永続化ルールの共通基底 */
interface BaseImportMappingRule {
  /** ルール一意識別子 */
  id: string;
  /** CSV 側の元名称（保有金融機関名 / 大項目または「大項目 > 中項目」） */
  sourceKey: string;
  /** `merge` 時の対象 ID（または作成後の解決済み ID） */
  targetId?: string | null;
  /** `create` 時のアイコン */
  icon?: string;
  /** `create` 時の表示色 */
  color?: string;
  /** 更新日時（ISO 8601） */
  updatedAt: string;
}

/** CSV インポート時の口座マッピング永続化ルール */
export interface AccountMappingRule extends BaseImportMappingRule {
  /** マッピング種別（口座） */
  kind: "account";
  /** 割り当てアクション */
  action: AccountMappingAction;
  /** `create` 時の口座カテゴリ ID（`AccountCategory.id`） */
  accountCategoryId?: string;
}

/** CSV インポート時のカテゴリマッピング永続化ルール */
export interface CategoryMappingRule extends BaseImportMappingRule {
  /** マッピング種別（カテゴリ） */
  kind: "category";
  /** カテゴリマッピング時の収支区分 */
  categoryKind?: CategoryKind;
  /** 割り当てアクション */
  action: CategoryMappingAction;
  /** `custom_name` 時の指定カテゴリ名（例: `"食費 / 外食"`・`"給与"`） */
  customCategoryName?: string;
}

/** CSV インポート時の口座・カテゴリマッピング永続化ルール（Discriminated Union） */
export type ImportMappingRule = AccountMappingRule | CategoryMappingRule;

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

/**
 * Markdown ウィジェットのグリッド幅（BeerCSS `.grid` の `s12 m6 l4` / `s12 m6 l6` / `s12`
 * に対応）
 */
export type MarkdownWidgetSpan = "third" | "half" | "full";

/** カスタムページ内に配置する Markdown ウィジェット定義 */
export interface MarkdownWidget {
  /** ウィジェット ID */
  id: string;
  /** カード見出し（空文字の場合はカードヘッダーを省略） */
  title: string;
  /** グリッド幅（1/3・1/2・全幅） */
  span: MarkdownWidgetSpan;
  /** Markdown 本文（`{{数式}}` および `{{ブロック:...}}` を含む） */
  markdown: string;
  /** 表示順（昇順） */
  sortOrder: number;
  /** 表示有効フラグ */
  enabled: boolean;
}

/** Markdown ウィジェット式カスタムページ定義 */
export interface CustomPage {
  /** ページ ID */
  id: string;
  /** URL スラッグ（`/pages/<slug>` で参照） */
  slug: string;
  /** ページタイトル */
  title: string;
  /** Material Symbols アイコン名 */
  icon: string;
  /** ページ内に配置する Markdown ウィジェット一覧 */
  widgets: MarkdownWidget[];
  /** 表示順（昇順） */
  sortOrder: number;
  /** 作成日時（ISO 8601） */
  createdAt: string;
  /** 更新日時（ISO 8601） */
  updatedAt: string;
}

/** 下タブバー・左ドロワー・右ドロワーの3系統に表示するメニュー項目設定 */
export interface MenuLayoutItem {
  /** 識別 ID（標準ルート ID または `page:<customPageId>`） */
  id: string;
  /** 相対ルートパス */
  path: string;
  /** 表示ラベル */
  label: string;
  /** Material Symbols アイコン名 */
  icon: string;
  /** 下タブバー表示（モバイル・PC共通） */
  showInTabBar: boolean;
  /** 左ドロワー表示 */
  showInLeftDrawer: boolean;
  /** 右ドロワー表示 */
  showInRightDrawer: boolean;
  /** 表示順（昇順） */
  sortOrder: number;
  /** カスタムページ由来の項目か */
  isCustomPage?: boolean;
}

/** メニューレイアウト全体設定（全画面共通3系統） */
export interface MenuLayoutConfig {
  /** 下タブバーを有効にするか */
  enableTabBar: boolean;
  /** 左ドロワーを有効にするか */
  enableLeftDrawer: boolean;
  /** 右ドロワーを有効にするか */
  enableRightDrawer: boolean;
  /** メニュー項目一覧 */
  items: MenuLayoutItem[];
  /** メニュー設定編集を暗証番号（PIN）で保護するか */
  lockMenuEditingWithPin: boolean;
}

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
  /** サニタイズ済みカスタム CSS */
  customCss: string;
  /** PIN ロック用 PBKDF2 ハッシュ（Base64） */
  pinHash?: string;
  /** PIN ロック用ソルト（Base64・16B） */
  pinSalt?: string;
  /** PIN ロック用反復回数 */
  pinIterations?: number;
  /** メニューレイアウト設定（3系統） */
  menuLayout: MenuLayoutConfig;
  /** 更新日時（ISO 8601） */
  updatedAt: string;
}

/** 口座ごとの現在残高および内訳サマリ */
export interface AccountBalanceSummary {
  accountId: string;
  accountName: string;
  categoryId: string;
  categoryName: string;
  showBalance: boolean;
  includeInTotalAssets: boolean;
  includeInSpendable: boolean;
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

/** 日別収支サマリ（カレンダー表示用） */
export interface DailyCashflowSummary {
  /** 日付（`YYYY-MM-DD`） */
  date: string;
  /** 当日の収入合計 */
  incomeTotal: number;
  /** 当日の支出合計 */
  expenseTotal: number;
  /** 当日の収支差額 */
  netAmount: number;
  /** 当日の取引件数 */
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

/** 初期口座カテゴリの固定 ID 定数 */
export const DEFAULT_ACCOUNT_CATEGORY_IDS = {
  bankCash: "acc-cat-bank-cash",
  emoney: "acc-cat-emoney",
  lockedSavings: "acc-cat-locked-savings",
  passthrough: "acc-cat-passthrough",
  credit: "acc-cat-credit",
} as const;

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

/** タイムラインフィルタ等で「口座なし（accountId === null）」を識別するための値 */
export const UNLINKED_ACCOUNT_FILTER_VALUE = "__unlinked__";

/** アプリ設定の固定シングルトン ID */
export const DEFAULT_SETTINGS_ID = "default" as const;

/** 既定のテーマカラー */
export const DEFAULT_THEME_COLOR = "#804040";

/** PIN ハッシュ導出時の既定 PBKDF2 反復回数 */
export const DEFAULT_PIN_ITERATIONS = 210_000;

/** 初期「ホーム」カスタムページの固定 ID とスラッグ */
export const DEFAULT_HOME_PAGE_ID = "page-home" as const;
export const DEFAULT_HOME_PAGE_SLUG = "home" as const;

/** 既定の標準メニューレイアウト項目一覧 */
export const DEFAULT_MENU_LAYOUT_ITEMS: readonly MenuLayoutItem[] = [
  {
    id: "timeline",
    path: "timeline",
    label: "タイムライン",
    icon: "receipt_long",
    showInTabBar: true,
    showInLeftDrawer: true,
    showInRightDrawer: false,
    sortOrder: 1,
  },
  {
    id: "accounts",
    path: "accounts",
    label: "口座",
    icon: "account_balance_wallet",
    showInTabBar: true,
    showInLeftDrawer: true,
    showInRightDrawer: false,
    sortOrder: 2,
  },
  {
    id: "import",
    path: "import",
    label: "取り込み",
    icon: "upload_file",
    showInTabBar: false,
    showInLeftDrawer: true,
    showInRightDrawer: false,
    sortOrder: 3,
  },
  {
    id: "settings",
    path: "settings",
    label: "設定",
    icon: "settings",
    showInTabBar: true,
    showInLeftDrawer: true,
    showInRightDrawer: false,
    sortOrder: 4,
  },
  {
    id: "about",
    path: "about",
    label: "MoneyKeeperについて",
    icon: "info",
    showInTabBar: false,
    showInLeftDrawer: true,
    showInRightDrawer: false,
    sortOrder: 5,
  },
];
