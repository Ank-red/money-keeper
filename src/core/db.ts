/**
 * MoneyKeeper IndexedDB (Dexie.js) 永続化基盤
 *
 * Markdown ウィジェット式カスタムページと全画面共通 3 系統メニューを前提とした
 * クリーンな単一スキーマと初回シード・締め出し防止正規化を提供する。
 */

import type { EntityTable } from "dexie";
import Dexie from "dexie";
import { sanitizeCustomCss } from "./cssSanitizer.ts";
import { isValidPinIterations } from "./pinLock.ts";
import type {
  Account,
  AccountCategory,
  AppSettings,
  Budget,
  Category,
  CustomPage,
  ImportMappingRule,
  MenuLayoutConfig,
  MenuLayoutItem,
  RawEvent,
  Transaction,
} from "./types.ts";
import {
  DEFAULT_ACCOUNT_CATEGORY_IDS,
  DEFAULT_ACCOUNT_IDS,
  DEFAULT_CATEGORY_IDS,
  DEFAULT_HOME_PAGE_ID,
  DEFAULT_HOME_PAGE_SLUG,
  DEFAULT_MENU_LAYOUT_ITEMS,
  DEFAULT_SETTINGS_ID,
  DEFAULT_THEME_COLOR,
} from "./types.ts";

/** データベース名（新スキーマ用に分離し旧開発端末 DB との競合を防止） */
const MONEY_KEEPER_DB_NAME = "MoneyKeeperDB_v3";

/** HEX カラー文字列の妥当性検証パターン */
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/** カスタムページ用メニュー項目 ID を生成する */
function buildCustomPageMenuItemId(pageId: string): string {
  return `page:${pageId}`;
}

/** 有効になっているメニュー系統（下タブバー・左ドロワー・右ドロワー）の数を返す */
export function countEnabledMenuSystems(
  layout: Pick<
    MenuLayoutConfig,
    "enableTabBar" | "enableLeftDrawer" | "enableRightDrawer"
  >,
): number {
  return (
    (layout.enableTabBar ? 1 : 0) +
    (layout.enableLeftDrawer ? 1 : 0) +
    (layout.enableRightDrawer ? 1 : 0)
  );
}

/** 現在有効なメニュー系統の中で「設定（settings）」が表示 ON になっている箇所数を返す */
export function countActiveSettingsPlacements(
  layout: MenuLayoutConfig,
): number {
  const settingsItem = layout.items.find((item) => item.id === "settings");
  if (!settingsItem) {
    return 0;
  }
  return (
    (layout.enableTabBar && settingsItem.showInTabBar ? 1 : 0) +
    (layout.enableLeftDrawer && settingsItem.showInLeftDrawer ? 1 : 0) +
    (layout.enableRightDrawer && settingsItem.showInRightDrawer ? 1 : 0)
  );
}

/** 初期シード用の「ホーム」カスタムページ一覧を生成する */
export function createDefaultCustomPages(
  now: string = new Date().toISOString(),
): CustomPage[] {
  return [
    {
      id: DEFAULT_HOME_PAGE_ID,
      slug: DEFAULT_HOME_PAGE_SLUG,
      title: "ホーム",
      icon: "home",
      widgets: [
        {
          id: "widget-home-summary",
          title: "今月の収支",
          span: "half",
          markdown: "{{ブロック:今月の収支}}",
          sortOrder: 0,
          enabled: true,
        },
        {
          id: "widget-home-balances",
          title: "総資産・口座残高",
          span: "half",
          markdown: "{{ブロック:口座残高}}",
          sortOrder: 1,
          enabled: true,
        },
        {
          id: "widget-home-categories",
          title: "カテゴリ別支出",
          span: "half",
          markdown: "{{ブロック:カテゴリ別支出}}",
          sortOrder: 2,
          enabled: true,
        },
        {
          id: "widget-home-recent",
          title: "最近の取引",
          span: "half",
          markdown: "{{ブロック:最近の取引(5)}}",
          sortOrder: 3,
          enabled: true,
        },
        {
          id: "widget-home-memo",
          title: "今月の振り返りメモ",
          span: "full",
          markdown: [
            "Markdown と `{{数式}}`・`{{ブロック:...}}` を組み合わせて自由にカスタマイズできます。",
            "",
            "- 使える残高（流動資産）: **{{使える残高}} 円**",
            "- 総資産残高: **{{総残高}} 円**",
            "- 今月の収支差額: **{{今月の収支}} 円**",
            "- 収入の 20% 目安から食費を引いた余力: **{{ROUND(今月の収入 * 0.2 - 食費)}} 円**",
          ].join("\n"),
          sortOrder: 4,
          enabled: true,
        },
      ],
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
    },
  ];
}

function buildDefaultMenuItemsForPages(
  customPages: readonly CustomPage[],
): MenuLayoutItem[] {
  const sortedPages = [...customPages].sort(
    (a, b) => a.sortOrder - b.sortOrder,
  );
  const homePage = sortedPages.find(
    (p) => p.id === DEFAULT_HOME_PAGE_ID || p.slug === DEFAULT_HOME_PAGE_SLUG,
  );
  const otherPages = sortedPages.filter((p) => p !== homePage);

  const items: MenuLayoutItem[] = [];
  if (homePage) {
    items.push({
      id: buildCustomPageMenuItemId(homePage.id),
      path: `pages/${homePage.slug}`,
      label: homePage.title,
      icon: homePage.icon || "home",
      showInTabBar: true,
      showInLeftDrawer: true,
      showInRightDrawer: false,
      sortOrder: 0,
      isCustomPage: true,
    });
  }

  for (const base of DEFAULT_MENU_LAYOUT_ITEMS) {
    items.push({ ...base });
  }

  for (const page of otherPages) {
    items.push({
      id: buildCustomPageMenuItemId(page.id),
      path: `pages/${page.slug}`,
      label: page.title,
      icon: page.icon || "article",
      showInTabBar: false,
      showInLeftDrawer: true,
      showInRightDrawer: false,
      sortOrder: items.length,
      isCustomPage: true,
    });
  }

  return items.map((item, sortOrder) => ({ ...item, sortOrder }));
}

/** 既定のメニューレイアウト設定を生成する */
export function createDefaultMenuLayoutConfig(
  customPages: readonly CustomPage[] = createDefaultCustomPages(),
): MenuLayoutConfig {
  return {
    enableTabBar: true,
    enableLeftDrawer: true,
    enableRightDrawer: false,
    items: buildDefaultMenuItemsForPages(customPages),
    lockMenuEditingWithPin: false,
  };
}

function normalizeRawMenuLayoutItems(
  rawItems: readonly MenuLayoutItem[] | undefined,
  baseById: ReadonlyMap<string, MenuLayoutItem>,
): { normalizedItems: MenuLayoutItem[]; seenIds: Set<string> } {
  const seenIds = new Set<string>();
  const normalizedItems: MenuLayoutItem[] = [];
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { normalizedItems, seenIds };
  }

  for (const entry of rawItems) {
    if (!entry || typeof entry.id !== "string" || seenIds.has(entry.id)) {
      continue;
    }
    const base = baseById.get(entry.id);
    if (!base) continue;

    seenIds.add(entry.id);
    const customLabel =
      typeof entry.label === "string" && entry.label.trim().length > 0
        ? entry.label.trim()
        : base.label;
    const customIcon =
      typeof entry.icon === "string" && entry.icon.trim().length > 0
        ? entry.icon.trim()
        : base.icon;

    normalizedItems.push({
      id: base.id,
      path: base.path,
      label: base.isCustomPage ? base.label : customLabel,
      icon: base.isCustomPage ? base.icon : customIcon,
      showInTabBar:
        typeof entry.showInTabBar === "boolean"
          ? entry.showInTabBar
          : base.showInTabBar,
      showInLeftDrawer:
        typeof entry.showInLeftDrawer === "boolean"
          ? entry.showInLeftDrawer
          : base.showInLeftDrawer,
      showInRightDrawer:
        typeof entry.showInRightDrawer === "boolean"
          ? entry.showInRightDrawer
          : base.showInRightDrawer,
      sortOrder: normalizedItems.length,
      isCustomPage: base.isCustomPage,
    });
  }
  return { normalizedItems, seenIds };
}

function ensureSettingsItemVisible(
  mergedItems: MenuLayoutItem[],
  flags: {
    enableTabBar: boolean;
    enableLeftDrawer: boolean;
    enableRightDrawer: boolean;
  },
): void {
  const settingsIdx = mergedItems.findIndex((item) => item.id === "settings");
  if (settingsIdx < 0) return;
  const settingsItem = mergedItems[settingsIdx]!;
  const hasVisibleSettings =
    (flags.enableTabBar && settingsItem.showInTabBar) ||
    (flags.enableLeftDrawer && settingsItem.showInLeftDrawer) ||
    (flags.enableRightDrawer && settingsItem.showInRightDrawer);
  if (hasVisibleSettings) return;

  mergedItems[settingsIdx] = {
    ...settingsItem,
    showInTabBar: flags.enableTabBar ? true : settingsItem.showInTabBar,
    showInLeftDrawer:
      !flags.enableTabBar && flags.enableLeftDrawer
        ? true
        : settingsItem.showInLeftDrawer,
    showInRightDrawer:
      !flags.enableTabBar && !flags.enableLeftDrawer && flags.enableRightDrawer
        ? true
        : settingsItem.showInRightDrawer,
  };
}

/**
 * メニューレイアウトを検証・正規化する
 *
 * 不変条件 1: `enableTabBar` / `enableLeftDrawer` / `enableRightDrawer` のうち最低 1 つは
 * `true` 不変条件 2: 有効（`true`）な系統の中に `id === "settings"` が表示 ON の箇所が最低 1 つあること
 */
export function validateAndNormalizeMenuLayout(
  raw: Partial<MenuLayoutConfig> | undefined,
  customPages: readonly CustomPage[] = createDefaultCustomPages(),
): MenuLayoutConfig {
  const defaultConfig = createDefaultMenuLayoutConfig(customPages);

  let enableTabBar =
    typeof raw?.enableTabBar === "boolean"
      ? raw.enableTabBar
      : defaultConfig.enableTabBar;
  const enableLeftDrawer =
    typeof raw?.enableLeftDrawer === "boolean"
      ? raw.enableLeftDrawer
      : defaultConfig.enableLeftDrawer;
  const enableRightDrawer =
    typeof raw?.enableRightDrawer === "boolean"
      ? raw.enableRightDrawer
      : defaultConfig.enableRightDrawer;

  if (!enableTabBar && !enableLeftDrawer && !enableRightDrawer) {
    enableTabBar = true;
  }

  const baseItems = buildDefaultMenuItemsForPages(customPages);
  const baseById = new Map(baseItems.map((item) => [item.id, item]));
  const { normalizedItems, seenIds } = normalizeRawMenuLayoutItems(
    raw?.items,
    baseById,
  );

  // 未登録の初期ホームは先頭、それ以外の不足項目・新規カスタムページは末尾へ補完
  const homeItemId = buildCustomPageMenuItemId(DEFAULT_HOME_PAGE_ID);
  const missingHead: MenuLayoutItem[] = [];
  const missingTail: MenuLayoutItem[] = [];
  for (const base of baseItems) {
    if (seenIds.has(base.id)) continue;
    const target = base.id === homeItemId ? missingHead : missingTail;
    target.push({ ...base });
  }

  const mergedItems = [...missingHead, ...normalizedItems, ...missingTail].map(
    (item, sortOrder) => ({ ...item, sortOrder }),
  );

  // 不変条件 2: 有効なメニュー系統内に「設定（settings）」が最低 1 箇所 ON であること
  ensureSettingsItemVisible(mergedItems, {
    enableTabBar,
    enableLeftDrawer,
    enableRightDrawer,
  });

  return {
    enableTabBar,
    enableLeftDrawer,
    enableRightDrawer,
    items: mergedItems,
    lockMenuEditingWithPin: Boolean(raw?.lockMenuEditingWithPin),
  };
}

/** 既定のアプリ設定を生成する */
export function createDefaultAppSettings(
  now: string = new Date().toISOString(),
  customPages: readonly CustomPage[] = createDefaultCustomPages(now),
): AppSettings {
  return {
    id: DEFAULT_SETTINGS_ID,
    themeColor: DEFAULT_THEME_COLOR,
    themeMode: "auto",
    reducedMotion: "auto",
    customCss: "",
    menuLayout: createDefaultMenuLayoutConfig(customPages),
    updatedAt: now,
  };
}

function extractCompletePinSettings(existing: Partial<AppSettings>): {
  pinHash?: string;
  pinSalt?: string;
  pinIterations?: number;
} {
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
  if (!pinHash || !pinSalt || !pinIterations) {
    return {};
  }
  return { pinHash, pinSalt, pinIterations };
}

/** 任意の `AppSettings` 入力を検証・サニタイズし、締め出し防止を保証した最新形式へ正規化する */
export function sanitizeAppSettings(
  existing: Partial<AppSettings> | undefined,
  customPages: readonly CustomPage[] = createDefaultCustomPages(),
  now: string = new Date().toISOString(),
): AppSettings {
  const defaults = createDefaultAppSettings(now, customPages);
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

  const customCss =
    typeof existing.customCss === "string"
      ? sanitizeCustomCss(existing.customCss).css
      : "";

  const pinFields = extractCompletePinSettings(existing);

  return {
    id: DEFAULT_SETTINGS_ID,
    themeColor,
    themeMode,
    reducedMotion,
    customCss,
    pinHash: pinFields.pinHash,
    pinSalt: pinFields.pinSalt,
    pinIterations: pinFields.pinIterations,
    menuLayout: validateAndNormalizeMenuLayout(
      existing.menuLayout,
      customPages,
    ),
    updatedAt:
      typeof existing.updatedAt === "string" && existing.updatedAt.length > 0
        ? existing.updatedAt
        : now,
  };
}

/** MoneyKeeper 用 Dexie データベースクラス（クリーン単一スキーマ） */
export class MoneyKeeperDatabase extends Dexie {
  accountCategories!: EntityTable<AccountCategory, "id">;
  accounts!: EntityTable<Account, "id">;
  categories!: EntityTable<Category, "id">;
  rawEvents!: EntityTable<RawEvent, "id">;
  transactions!: EntityTable<Transaction, "id">;
  budgets!: EntityTable<Budget, "id">;
  appSettings!: EntityTable<AppSettings, "id">;
  customPages!: EntityTable<CustomPage, "id">;
  importMappingRules!: EntityTable<ImportMappingRule, "id">;

  constructor(name: string = MONEY_KEEPER_DB_NAME) {
    super(name);
    this.version(1).stores({
      accountCategories: "id, sortOrder",
      accounts: "id, categoryId, linkedAccountId, sortOrder, archived",
      categories: "id, kind, parentId, sortOrder, archived",
      rawEvents:
        "id, source, occurredDate, externalId, [source+externalId], importedAt",
      transactions: "id, date, type, accountId, toAccountId, categoryId",
      budgets: "id, categoryId, yearMonth",
      appSettings: "id",
      customPages: "id, slug, sortOrder",
      importMappingRules: "id, [kind+sourceKey], kind, sourceKey",
    });
  }
}

/** アプリ全体で共有する既定の Dexie インスタンス */
export const db = new MoneyKeeperDatabase();

/** 初期シード用の口座カテゴリ一覧を生成する */
export function createDefaultAccountCategories(): AccountCategory[] {
  return [
    {
      id: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
      name: "普通預金・現金",
      icon: "account_balance",
      showBalance: true,
      includeInTotalAssets: true,
      includeInSpendable: true,
      sortOrder: 0,
    },
    {
      id: DEFAULT_ACCOUNT_CATEGORY_IDS.emoney,
      name: "電子マネー・IC",
      icon: "contactless",
      showBalance: true,
      includeInTotalAssets: true,
      includeInSpendable: true,
      sortOrder: 1,
    },
    {
      id: DEFAULT_ACCOUNT_CATEGORY_IDS.lockedSavings,
      name: "ロック貯蓄・積立",
      icon: "savings",
      showBalance: true,
      includeInTotalAssets: true,
      includeInSpendable: false,
      sortOrder: 2,
    },
    {
      id: DEFAULT_ACCOUNT_CATEGORY_IDS.passthrough,
      name: "デビット・決済通過枠",
      icon: "credit_card",
      showBalance: false,
      includeInTotalAssets: false,
      includeInSpendable: false,
      sortOrder: 3,
    },
    {
      id: DEFAULT_ACCOUNT_CATEGORY_IDS.credit,
      name: "クレジットカード",
      icon: "credit_score",
      showBalance: true,
      includeInTotalAssets: true,
      includeInSpendable: true,
      sortOrder: 4,
    },
  ];
}

/** 初期シード用の固定口座一覧を生成する */
export function createDefaultAccounts(
  now: string = new Date().toISOString(),
): Account[] {
  return [
    {
      id: DEFAULT_ACCOUNT_IDS.cash,
      name: "現金",
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
      linkedAccountId: null,
      linkBehavior: "none",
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
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
      linkedAccountId: null,
      linkBehavior: "none",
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
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.emoney,
      linkedAccountId: null,
      linkBehavior: "none",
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
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.credit,
      linkedAccountId: null,
      linkBehavior: "none",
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

/** 初回起動時のみ固定 ID で初期口座・基本カテゴリ・初期「ホーム」ページ・既定設定をシードする */
async function seedInitialData(
  database: MoneyKeeperDatabase = db,
): Promise<void> {
  const now = new Date().toISOString();
  await database.transaction(
    "rw",
    [
      database.accountCategories,
      database.accounts,
      database.categories,
      database.appSettings,
      database.customPages,
    ],
    async () => {
      if ((await database.accountCategories.count()) === 0) {
        await database.accountCategories.bulkAdd(
          createDefaultAccountCategories(),
        );
      }
      if ((await database.accounts.count()) === 0) {
        await database.accounts.bulkAdd(createDefaultAccounts(now));
      }
      if ((await database.categories.count()) === 0) {
        await database.categories.bulkAdd(createDefaultCategories());
      }
      let pages = await database.customPages.orderBy("sortOrder").toArray();
      if (pages.length === 0) {
        pages = createDefaultCustomPages(now);
        await database.customPages.bulkAdd(pages);
      }
      const existingSettings =
        await database.appSettings.get(DEFAULT_SETTINGS_ID);
      if (!existingSettings) {
        await database.appSettings.add(createDefaultAppSettings(now, pages));
      } else {
        await database.appSettings.put(
          sanitizeAppSettings(existingSettings, pages, now),
        );
      }
    },
  );
}

let defaultDbInitPromise: Promise<void> | null = null;

/** データベースを初期化する（初期シードを実行） */
export async function initializeDatabase(
  database: MoneyKeeperDatabase = db,
): Promise<void> {
  if (database === db) {
    if (!defaultDbInitPromise) {
      defaultDbInitPromise = seedInitialData(database).catch((err: unknown) => {
        defaultDbInitPromise = null;
        throw err;
      });
    }
    return defaultDbInitPromise;
  }
  await seedInitialData(database);
}

/** 同一 `(yearMonth, categoryId)` スコープに一致する既存予算を検索する */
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

/** 同一 `(yearMonth, categoryId)` の重複レコード作成を防ぎつつ予算を upsert 保存する */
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
    const saved: Budget = { id: targetId, categoryId, yearMonth, limitAmount };

    if (removedDuplicateIds.length > 0) {
      await database.budgets.bulkDelete(removedDuplicateIds);
    }
    await database.budgets.put(saved);
    return { saved, removedDuplicateIds };
  });
}
