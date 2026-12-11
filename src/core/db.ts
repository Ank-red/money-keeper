/**
 * MoneyKeeper IndexedDB (Dexie.js) 永続化基盤（v2 スキーマ対応）
 *
 * 初回起動時の固定 ID シード、旧プロトタイプ時代の `localStorage` データからの
 * 1 回限り安全移行、および Dexie v1 → v2 非破壊マイグレーションを担う。
 */

import Dexie, { type EntityTable } from "dexie";
import { sanitizeCustomCss } from "./cssSanitizer";
import { isValidPinIterations } from "./pinLock";
import {
  type Account,
  type AppSettings,
  type Budget,
  type Category,
  type CustomPage,
  type DashboardWidgetConfig,
  type DashboardWidgetType,
  DEFAULT_ACCOUNT_IDS,
  DEFAULT_CATEGORY_IDS,
  DEFAULT_DASHBOARD_ORDER,
  DEFAULT_MENU_LAYOUT_ITEMS,
  DEFAULT_SETTINGS_ID,
  DEFAULT_THEME_COLOR,
  type ImportMappingRule,
  type MenuLayoutConfig,
  type MenuLayoutItem,
  type RawEvent,
  type Transaction,
} from "./types";

/** データベース名 */
export const MONEY_KEEPER_DB_NAME = "MoneyKeeperDB";

/** 旧 localStorage 移行完了を記録するキー */
const LEGACY_MIGRATION_FLAG_KEY = "mk:legacy-migrated-v1";

/** HEX カラー文字列の妥当性検証パターン */
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/** 日付文字列（YYYY-MM-DD）の妥当性検証パターン */
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** 既定のメニューレイアウト設定を生成する */
export function createDefaultMenuLayoutConfig(): MenuLayoutConfig {
  return {
    items: DEFAULT_MENU_LAYOUT_ITEMS.map((item) => ({ ...item })),
    lockMenuEditingWithPin: false,
  };
}

/**
 * 任意のメニューレイアウト設定を標準項目と整合させて正規化する
 *
 * v1 からの移行や将来新ルートが増えた場合でも既存順序を維持しつつ不足項目を末尾補完する。
 */
export function normalizeMenuLayoutConfig(
  raw: Partial<MenuLayoutConfig> | undefined,
): MenuLayoutConfig {
  const defaultConfig = createDefaultMenuLayoutConfig();
  if (!raw || !Array.isArray(raw.items) || raw.items.length === 0) {
    return {
      ...defaultConfig,
      lockMenuEditingWithPin: Boolean(raw?.lockMenuEditingWithPin),
    };
  }

  const defaultById = new Map(defaultConfig.items.map((i) => [i.id, i]));
  const seenIds = new Set<string>();
  const normalized: MenuLayoutItem[] = [];

  for (const item of raw.items) {
    if (!item || typeof item.id !== "string" || seenIds.has(item.id)) {
      continue;
    }
    const base = defaultById.get(item.id);
    if (!base) {
      continue;
    }
    seenIds.add(item.id);
    normalized.push({
      id: base.id,
      path: base.path,
      label:
        typeof item.label === "string" && item.label.trim().length > 0
          ? item.label.trim()
          : base.label,
      icon:
        typeof item.icon === "string" && item.icon.trim().length > 0
          ? item.icon.trim()
          : base.icon,
      showInAppBar:
        typeof item.showInAppBar === "boolean"
          ? item.showInAppBar
          : base.showInAppBar,
      showInTabBar:
        typeof item.showInTabBar === "boolean"
          ? item.showInTabBar
          : base.showInTabBar,
      showInDrawer:
        typeof item.showInDrawer === "boolean"
          ? item.showInDrawer
          : base.showInDrawer,
      sortOrder: normalized.length,
    });
  }

  for (const base of defaultConfig.items) {
    if (!seenIds.has(base.id)) {
      normalized.push({
        ...base,
        sortOrder: normalized.length,
      });
    }
  }

  return {
    items: normalized,
    lockMenuEditingWithPin: Boolean(raw.lockMenuEditingWithPin),
  };
}

const DEFAULT_WIDGET_METADATA: Record<
  string,
  { type: DashboardWidgetType; title: string; description: string }
> = {
  summary: {
    type: "summary",
    title: "今月の収支",
    description: "選択中の月の収入・支出サマリ",
  },
  categories: {
    type: "categories",
    title: "カテゴリ別支出",
    description: "今月の支出割合が高いカテゴリ",
  },
  balances: {
    type: "balances",
    title: "総資産残高",
    description: "有効口座の合算残高",
  },
  recent: {
    type: "recent",
    title: "最近の取引",
    description: "直近に登録された取引",
  },
};

/**
 * 既定または指定順から初期ダッシュボードウィジェット一覧を生成する
 */
export function createDefaultDashboardWidgets(
  order: readonly string[] = DEFAULT_DASHBOARD_ORDER,
): DashboardWidgetConfig[] {
  const uniqueOrder = Array.from(
    new Set([
      ...order.filter((id) => id in DEFAULT_WIDGET_METADATA),
      ...DEFAULT_DASHBOARD_ORDER,
    ]),
  );

  return uniqueOrder.map((id, index) => {
    const meta = DEFAULT_WIDGET_METADATA[id];
    return {
      id,
      type: meta.type,
      title: meta.title,
      description: meta.description,
      sortOrder: index,
      enabled: true,
    };
  });
}

/**
 * 初回起動時用のサンプルカスタムページを生成する
 */
export function createDefaultCustomPages(
  now: string = new Date().toISOString(),
): CustomPage[] {
  return [
    {
      id: "page-welcome-memo",
      slug: "budget-notes",
      title: "家計メモ",
      icon: "edit_note",
      markdown: [
        "# 今月の振り返りメモ",
        "",
        "カスタムページでは Markdown に加えて `{{数式}}` で現在の集計値を安全に埋め込めます。",
        "",
        "- 現在の総残高: **{{総残高}} 円**",
        "- 今月の収入: **{{今月の収入}} 円**",
        "- 今月の支出: **{{今月の支出}} 円**",
        "- 今月の収支差額: **{{今月の収支}} 円**",
        "- 収入の 20% 目安から食費を差し引いた余力: **{{ROUND(今月の収入 * 0.2 - 食費)}} 円**",
      ].join("\n"),
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
    },
  ];
}

/**
 * v1 の `AppSettings` レコードを非破壊で v2 スキーマへアップグレードする
 */
export function upgradeAppSettingsV1ToV2(
  existing: Partial<AppSettings> | undefined,
  now: string = new Date().toISOString(),
): AppSettings {
  const defaults = createDefaultAppSettings(now);
  if (!existing) {
    return defaults;
  }

  const themeColor =
    typeof existing.themeColor === "string" &&
    HEX_COLOR_PATTERN.test(existing.themeColor)
      ? existing.themeColor
      : defaults.themeColor;

  const themeMode =
    existing.themeMode === "light" ||
    existing.themeMode === "dark" ||
    existing.themeMode === "auto"
      ? existing.themeMode
      : defaults.themeMode;

  const reducedMotion =
    existing.reducedMotion === "on" ||
    existing.reducedMotion === "off" ||
    existing.reducedMotion === "auto"
      ? existing.reducedMotion
      : defaults.reducedMotion;

  const dashboardOrder =
    Array.isArray(existing.dashboardOrder) && existing.dashboardOrder.length > 0
      ? existing.dashboardOrder.filter(
          (item): item is string => typeof item === "string",
        )
      : defaults.dashboardOrder;

  const customCss =
    typeof existing.customCss === "string"
      ? sanitizeCustomCss(existing.customCss).css
      : "";

  const pinHash =
    typeof existing.pinHash === "string" && existing.pinHash.length > 0
      ? existing.pinHash
      : undefined;
  const pinSalt =
    typeof existing.pinSalt === "string" && existing.pinSalt.length > 0
      ? existing.pinSalt
      : undefined;
  const pinIterations = isValidPinIterations(existing.pinIterations)
    ? existing.pinIterations
    : undefined;
  const hasCompletePin = Boolean(pinHash && pinSalt && pinIterations);

  return {
    id: DEFAULT_SETTINGS_ID,
    themeColor,
    themeMode,
    reducedMotion,
    dashboardOrder,
    customCss,
    pinHash: hasCompletePin ? pinHash : undefined,
    pinSalt: hasCompletePin ? pinSalt : undefined,
    pinIterations: hasCompletePin ? pinIterations : undefined,
    menuLayout: normalizeMenuLayoutConfig(existing.menuLayout),
    updatedAt:
      typeof existing.updatedAt === "string" && existing.updatedAt.length > 0
        ? existing.updatedAt
        : now,
  };
}

/** MoneyKeeper 用 Dexie データベースクラス */
export class MoneyKeeperDatabase extends Dexie {
  accounts!: EntityTable<Account, "id">;
  categories!: EntityTable<Category, "id">;
  rawEvents!: EntityTable<RawEvent, "id">;
  transactions!: EntityTable<Transaction, "id">;
  budgets!: EntityTable<Budget, "id">;
  appSettings!: EntityTable<AppSettings, "id">;
  dashboardWidgets!: EntityTable<DashboardWidgetConfig, "id">;
  customPages!: EntityTable<CustomPage, "id">;
  importMappingRules!: EntityTable<ImportMappingRule, "id">;

  constructor(name: string = MONEY_KEEPER_DB_NAME) {
    super(name);
    this.version(1).stores({
      accounts: "id, type, sortOrder, archived",
      categories: "id, kind, sortOrder, archived",
      rawEvents: "id, source, occurredDate, externalId, importedAt",
      transactions: "id, date, type, accountId, toAccountId, categoryId",
      budgets: "id, categoryId, yearMonth",
      appSettings: "id",
    });

    this.version(2)
      .stores({
        accounts: "id, type, sortOrder, archived",
        categories: "id, kind, sortOrder, archived",
        rawEvents: "id, source, occurredDate, externalId, importedAt",
        transactions: "id, date, type, accountId, toAccountId, categoryId",
        budgets: "id, categoryId, yearMonth",
        appSettings: "id",
        dashboardWidgets: "id, type, sortOrder, enabled",
        customPages: "id, slug, sortOrder",
      })
      .upgrade(async (tx) => {
        const now = new Date().toISOString();
        const settingsTable = tx.table<Partial<AppSettings>, string>(
          "appSettings",
        );
        const existingSettings = await settingsTable.get(DEFAULT_SETTINGS_ID);
        const upgradedSettings = upgradeAppSettingsV1ToV2(
          existingSettings,
          now,
        );
        await settingsTable.put(upgradedSettings);

        const widgetsTable = tx.table<DashboardWidgetConfig, string>(
          "dashboardWidgets",
        );
        if ((await widgetsTable.count()) === 0) {
          await widgetsTable.bulkPut(
            createDefaultDashboardWidgets(upgradedSettings.dashboardOrder),
          );
        }
      });

    this.version(3)
      .stores({
        accounts: "id, type, sortOrder, archived",
        categories: "id, kind, sortOrder, archived",
        rawEvents:
          "id, source, occurredDate, externalId, [source+externalId], importedAt",
        transactions: "id, date, type, accountId, toAccountId, categoryId",
        budgets: "id, categoryId, yearMonth",
        appSettings: "id",
        dashboardWidgets: "id, type, sortOrder, enabled",
        customPages: "id, slug, sortOrder",
        importMappingRules: "id, [kind+sourceKey], kind, sourceKey",
      })
      .upgrade(async (tx) => {
        const rawTable = tx.table<RawEvent, string>("rawEvents");
        await rawTable.toCollection().modify((raw) => {
          if (raw.externalId === undefined) {
            raw.externalId = null;
          }
          if (
            raw.source === "csv" &&
            raw.payload &&
            raw.payload.connectorId === "moneyforward-csv"
          ) {
            raw.source = "moneyforward-csv";
            if (
              typeof raw.externalId === "string" &&
              raw.externalId.startsWith("mf:")
            ) {
              raw.externalId = raw.externalId.slice(3);
            }
          }
        });
      });
  }
}

/** アプリ全体で共有する既定の Dexie インスタンス */
export const db = new MoneyKeeperDatabase();

/** 初期シード用の固定口座一覧を生成する */
export function createDefaultAccounts(
  now: string = new Date().toISOString(),
): Account[] {
  return [
    {
      id: DEFAULT_ACCOUNT_IDS.cash,
      name: "現金",
      type: "cash",
      initialBalance: 0,
      icon: "payments",
      sortOrder: 0,
      archived: false,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: DEFAULT_ACCOUNT_IDS.bankMain,
      name: "銀行口座",
      type: "bank",
      initialBalance: 0,
      icon: "account_balance",
      sortOrder: 1,
      archived: false,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: DEFAULT_ACCOUNT_IDS.emoney,
      name: "電子マネー",
      type: "emoney",
      initialBalance: 0,
      icon: "contactless",
      sortOrder: 2,
      archived: false,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: DEFAULT_ACCOUNT_IDS.credit,
      name: "クレジットカード",
      type: "credit",
      initialBalance: 0,
      icon: "credit_card",
      sortOrder: 3,
      archived: false,
      createdAt: now,
      updatedAt: now,
    },
  ];
}

/** 初期シード用の固定カテゴリ一覧を生成する */
export function createDefaultCategories(): Category[] {
  return [
    {
      id: DEFAULT_CATEGORY_IDS.expenseFood,
      name: "食費",
      kind: "expense",
      color: "#e57373",
      icon: "restaurant",
      sortOrder: 0,
      archived: false,
    },
    {
      id: DEFAULT_CATEGORY_IDS.expenseDaily,
      name: "日用品",
      kind: "expense",
      color: "#ffb74d",
      icon: "shopping_bag",
      sortOrder: 1,
      archived: false,
    },
    {
      id: DEFAULT_CATEGORY_IDS.expenseTransport,
      name: "交通費",
      kind: "expense",
      color: "#64b5f6",
      icon: "train",
      sortOrder: 2,
      archived: false,
    },
    {
      id: DEFAULT_CATEGORY_IDS.expenseUtility,
      name: "水道・光熱・通信",
      kind: "expense",
      color: "#4db6ac",
      icon: "bolt",
      sortOrder: 3,
      archived: false,
    },
    {
      id: DEFAULT_CATEGORY_IDS.expenseHousing,
      name: "住居",
      kind: "expense",
      color: "#a1887f",
      icon: "home",
      sortOrder: 4,
      archived: false,
    },
    {
      id: DEFAULT_CATEGORY_IDS.expenseHobby,
      name: "趣味・娯楽",
      kind: "expense",
      color: "#ba68c8",
      icon: "sports_esports",
      sortOrder: 5,
      archived: false,
    },
    {
      id: DEFAULT_CATEGORY_IDS.expenseMedical,
      name: "医療・健康",
      kind: "expense",
      color: "#81c784",
      icon: "medical_services",
      sortOrder: 6,
      archived: false,
    },
    {
      id: DEFAULT_CATEGORY_IDS.expenseOther,
      name: "その他支出",
      kind: "expense",
      color: "#90a4ae",
      icon: "category",
      sortOrder: 7,
      archived: false,
    },
    {
      id: DEFAULT_CATEGORY_IDS.incomeSalary,
      name: "給与",
      kind: "income",
      color: "#4caf50",
      icon: "work",
      sortOrder: 100,
      archived: false,
    },
    {
      id: DEFAULT_CATEGORY_IDS.incomeSide,
      name: "副収入",
      kind: "income",
      color: "#26a69a",
      icon: "savings",
      sortOrder: 101,
      archived: false,
    },
    {
      id: DEFAULT_CATEGORY_IDS.incomeOther,
      name: "その他収入",
      kind: "income",
      color: "#66bb6a",
      icon: "attach_money",
      sortOrder: 102,
      archived: false,
    },
  ];
}

/** 既定のアプリ設定を生成する */
export function createDefaultAppSettings(
  now: string = new Date().toISOString(),
): AppSettings {
  return {
    id: DEFAULT_SETTINGS_ID,
    themeColor: DEFAULT_THEME_COLOR,
    themeMode: "auto",
    reducedMotion: "auto",
    dashboardOrder: [...DEFAULT_DASHBOARD_ORDER],
    customCss: "",
    menuLayout: createDefaultMenuLayoutConfig(),
    updatedAt: now,
  };
}

/**
 * 初回起動時のみ固定 ID で初期口座・基本カテゴリ・既定設定・初期ウィジェット・サンプルページをシードする
 *
 * 既存データがあるテーブルには手を付けないため、リロードしても ID は一切変化しない。
 */
export async function seedInitialData(
  database: MoneyKeeperDatabase = db,
): Promise<void> {
  const now = new Date().toISOString();
  await database.transaction(
    "rw",
    [
      database.accounts,
      database.categories,
      database.appSettings,
      database.dashboardWidgets,
      database.customPages,
    ],
    async () => {
      if ((await database.accounts.count()) === 0) {
        await database.accounts.bulkAdd(createDefaultAccounts(now));
      }
      if ((await database.categories.count()) === 0) {
        await database.categories.bulkAdd(createDefaultCategories());
      }
      const existingSettings =
        await database.appSettings.get(DEFAULT_SETTINGS_ID);
      const isBrandNewInstall = !existingSettings;
      if (!existingSettings) {
        await database.appSettings.add(createDefaultAppSettings(now));
      } else {
        // v1 から持ち上がった設定の欠落フィールドを補完する
        const normalized = upgradeAppSettingsV1ToV2(existingSettings, now);
        await database.appSettings.put(normalized);
      }
      if ((await database.dashboardWidgets.count()) === 0) {
        const order =
          existingSettings?.dashboardOrder ?? DEFAULT_DASHBOARD_ORDER;
        await database.dashboardWidgets.bulkAdd(
          createDefaultDashboardWidgets(order),
        );
      }
      if (isBrandNewInstall && (await database.customPages.count()) === 0) {
        await database.customPages.bulkAdd(createDefaultCustomPages(now));
      }
    },
  );
}

/** 旧 localStorage 取引レコードの安全な取り出し用型 */
interface LegacyTransactionRecord {
  id?: unknown;
  date?: unknown;
  amount?: unknown;
  description?: unknown;
  payee?: unknown;
  accountId?: unknown;
  type?: unknown;
}

/** 旧 dashboardOrder（数値 ID `"1".."4"`）から新カード ID への変換マップ */
const LEGACY_DASHBOARD_ID_MAP: Record<string, string> = {
  "1": "summary",
  "2": "categories",
  "3": "balances",
  "4": "recent",
};

/**
 * 旧 `localStorage` (`transactions` / `dashboardOrder` / `userThemeColor`) から
 * Dexie へ 1 回限り安全に移行するヘルパー
 */
export async function migrateLegacyLocalStorage(
  database: MoneyKeeperDatabase = db,
  storage?: Storage,
): Promise<boolean> {
  const resolvedStorage =
    storage ??
    (typeof globalThis.localStorage !== "undefined"
      ? globalThis.localStorage
      : undefined);
  if (!resolvedStorage) {
    return false;
  }

  try {
    if (resolvedStorage.getItem(LEGACY_MIGRATION_FLAG_KEY) === "1") {
      return false;
    }

    const now = new Date().toISOString();
    let migratedAny = false;

    // 1. 旧 transactions の移行
    const rawTransactionsJson = resolvedStorage.getItem("transactions");
    if (rawTransactionsJson) {
      const parsed: unknown = JSON.parse(rawTransactionsJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const existingAccounts = await database.accounts.toArray();
        const validAccountIds = new Set(existingAccounts.map((a) => a.id));
        const fallbackAccountId =
          existingAccounts[0]?.id ?? DEFAULT_ACCOUNT_IDS.cash;

        const rawEventsToInsert: RawEvent[] = [];
        const transactionsToInsert: Transaction[] = [];

        for (const entry of parsed) {
          if (!entry || typeof entry !== "object") {
            continue;
          }
          const rec = entry as LegacyTransactionRecord;
          const numericAmount =
            typeof rec.amount === "number" && Number.isFinite(rec.amount)
              ? Math.abs(rec.amount)
              : 0;
          if (numericAmount <= 0) {
            continue;
          }

          const date =
            typeof rec.date === "string" && ISO_DATE_PATTERN.test(rec.date)
              ? rec.date
              : now.slice(0, 10);
          const txType =
            rec.type === "income" || rec.type === "expense"
              ? rec.type
              : "expense";
          const txId =
            typeof rec.id === "string" && rec.id.trim().length > 0
              ? rec.id.trim()
              : crypto.randomUUID();
          const rawAccountId =
            typeof rec.accountId === "string" ? rec.accountId : "";
          const resolvedAccountId = validAccountIds.has(rawAccountId)
            ? rawAccountId
            : fallbackAccountId;
          const description =
            typeof rec.description === "string" ? rec.description.trim() : "";
          const payee = typeof rec.payee === "string" ? rec.payee.trim() : "";

          const rawEventId = `legacy-${txId}`;
          rawEventsToInsert.push({
            id: rawEventId,
            source: "legacy_migration",
            externalId: txId,
            importedAt: now,
            occurredDate: date,
            amount: txType === "expense" ? -numericAmount : numericAmount,
            description,
            payee: payee || undefined,
            accountId: resolvedAccountId,
            payload: { ...rec },
          });

          transactionsToInsert.push({
            id: txId,
            date,
            type: txType,
            amount: numericAmount,
            accountId: resolvedAccountId,
            categoryId:
              txType === "expense"
                ? DEFAULT_CATEGORY_IDS.expenseOther
                : DEFAULT_CATEGORY_IDS.incomeOther,
            payee,
            description,
            rawEventIds: [rawEventId],
            createdAt: now,
            updatedAt: now,
          });
        }

        if (transactionsToInsert.length > 0) {
          await database.transaction(
            "rw",
            [database.rawEvents, database.transactions],
            async () => {
              await database.rawEvents.bulkPut(rawEventsToInsert);
              await database.transactions.bulkPut(transactionsToInsert);
            },
          );
          migratedAny = true;
        }
      }
    }

    // 2. 旧 dashboardOrder / userThemeColor の移行
    const rawOrderJson = resolvedStorage.getItem("dashboardOrder");
    const rawThemeColor = resolvedStorage.getItem("userThemeColor");
    if (rawOrderJson || rawThemeColor) {
      const currentSettings = upgradeAppSettingsV1ToV2(
        await database.appSettings.get(DEFAULT_SETTINGS_ID),
        now,
      );

      let nextDashboardOrder = currentSettings.dashboardOrder;
      if (rawOrderJson) {
        const parsedOrder: unknown = JSON.parse(rawOrderJson);
        if (Array.isArray(parsedOrder)) {
          const mappedOrder = parsedOrder
            .filter((item): item is string => typeof item === "string")
            .map((id) => LEGACY_DASHBOARD_ID_MAP[id] ?? id)
            .filter((id) => DEFAULT_DASHBOARD_ORDER.includes(id));

          const uniqueOrder = Array.from(new Set(mappedOrder));
          const missingIds = DEFAULT_DASHBOARD_ORDER.filter(
            (id) => !uniqueOrder.includes(id),
          );
          if (uniqueOrder.length > 0) {
            nextDashboardOrder = [...uniqueOrder, ...missingIds];
            migratedAny = true;
          }
        }
      }

      let nextThemeColor = currentSettings.themeColor;
      if (rawThemeColor && HEX_COLOR_PATTERN.test(rawThemeColor.trim())) {
        nextThemeColor = rawThemeColor.trim();
        migratedAny = true;
      }

      await database.appSettings.put({
        ...currentSettings,
        dashboardOrder: nextDashboardOrder,
        themeColor: nextThemeColor,
        updatedAt: now,
      });
    }

    resolvedStorage.setItem(LEGACY_MIGRATION_FLAG_KEY, "1");
    return migratedAny;
  } catch {
    // 破損した localStorage やアクセス制限環境でもアプリ起動を阻害しない
    return false;
  }
}

let defaultDbInitPromise: Promise<void> | null = null;

/**
 * データベースを初期化する（初期シード＋旧 localStorage からの 1 回限り移行）
 */
export async function initializeDatabase(
  database: MoneyKeeperDatabase = db,
): Promise<void> {
  if (database === db) {
    if (!defaultDbInitPromise) {
      defaultDbInitPromise = (async () => {
        await seedInitialData(database);
        await migrateLegacyLocalStorage(database);
      })().catch((err) => {
        defaultDbInitPromise = null;
        throw err;
      });
    }
    return defaultDbInitPromise;
  }

  await seedInitialData(database);
  await migrateLegacyLocalStorage(database);
}

/**
 * 同一 `(yearMonth, categoryId)` スコープに一致する既存予算を検索する
 */
export function findMatchingBudget(
  budgets: readonly Budget[],
  categoryId: string | undefined,
  yearMonth: string | undefined,
): Budget | undefined {
  const normalizedCategoryId = categoryId?.trim() || undefined;
  const normalizedYearMonth = yearMonth?.trim() || undefined;
  return budgets.find(
    (b) =>
      (b.categoryId || undefined) === normalizedCategoryId &&
      (b.yearMonth || undefined) === normalizedYearMonth,
  );
}

/**
 * 同一 `(yearMonth, categoryId)` の重複レコード作成を防ぎつつ予算を upsert 保存する
 */
export async function upsertBudgetRecord(
  database: MoneyKeeperDatabase,
  input: {
    id?: string;
    categoryId?: string;
    yearMonth?: string;
    limitAmount: number;
  },
): Promise<{ saved: Budget; removedDuplicateIds: string[] }> {
  if (!Number.isFinite(input.limitAmount) || input.limitAmount < 0) {
    throw new Error("予算上限額は 0 以上の数値で入力してください。");
  }
  const categoryId = input.categoryId?.trim() || undefined;
  const yearMonth = input.yearMonth?.trim() || undefined;
  const limitAmount = Math.round(input.limitAmount);

  return database.transaction("rw", [database.budgets], async () => {
    const allBudgets = await database.budgets.toArray();
    const sameScope = allBudgets.filter(
      (b) =>
        (b.categoryId || undefined) === categoryId &&
        (b.yearMonth || undefined) === yearMonth,
    );
    const targetId = input.id ?? sameScope[0]?.id ?? crypto.randomUUID();
    const removedDuplicateIds = sameScope
      .map((b) => b.id)
      .filter((id) => id !== targetId);

    const saved: Budget = {
      id: targetId,
      categoryId,
      yearMonth,
      limitAmount,
    };

    if (removedDuplicateIds.length > 0) {
      await database.budgets.bulkDelete(removedDuplicateIds);
    }
    await database.budgets.put(saved);
    return { saved, removedDuplicateIds };
  });
}
