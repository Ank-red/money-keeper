import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileModule } from "svelte/compiler";
import { serializeBackupJson } from "../src/core/backup";
import {
  createDefaultAccounts,
  createDefaultAppSettings,
  createDefaultCategories,
  createDefaultCustomPages,
  type MoneyKeeperDatabase,
} from "../src/core/db";
import { createPinRecord } from "../src/core/pinLock";
import type {
  Account,
  AppSettings,
  Budget,
  Category,
  CustomPage,
  ImportMappingRule,
  RawEvent,
  Transaction,
} from "../src/core/types";
import type {
  LedgerState as LedgerStateClass,
  reorderAccountList as reorderAccountListFn,
  safeDeepClone as safeDeepCloneFn,
} from "../src/states/ledgerState.svelte";
import type {
  SettingsPersistenceAdapter,
  SettingsState as SettingsStateClass,
  SettingsStorageLike,
} from "../src/states/settingsState.svelte";
import type { TransactionModalState as TransactionModalStateClass } from "../src/states/transactionModal.svelte";

const PLUGIN_GUARD_KEY = "__mkSvelteModulePluginRegistered";
const NOW = "2026-12-08T00:00:00.000Z";

function ensureSvelteRuneModuleLoader(): void {
  const globalRecord = globalThis as Record<string, unknown>;
  if (globalRecord[PLUGIN_GUARD_KEY]) {
    return;
  }
  globalRecord[PLUGIN_GUARD_KEY] = true;

  const transpiler = new Bun.Transpiler({ loader: "ts" });
  Bun.plugin({
    name: "mk-svelte-rune-module-loader",
    setup(build) {
      build.onLoad({ filter: /\.svelte\.ts$/ }, (args) => {
        const tsSource = readFileSync(args.path, "utf8");
        const jsSource = transpiler.transformSync(tsSource);
        const compiled = compileModule(jsSource, {
          filename: args.path,
          generate: "client",
        });
        return {
          contents: compiled.js.code,
          loader: "js",
        };
      });
    },
  });
}

/** IndexedDB の構造化クローン（Proxy で例外送出）を忠実に再現するインメモリ偽テーブル */
function createInMemoryTable<T extends { id: string }>(initial: T[] = []) {
  const map = new Map<string, T>(
    initial.map((item) => [item.id, structuredClone(item)]),
  );

  return {
    async toArray(): Promise<T[]> {
      return Array.from(map.values(), (v) => structuredClone(v));
    },
    orderBy(field: keyof T) {
      return {
        async toArray(): Promise<T[]> {
          return Array.from(map.values(), (v) => structuredClone(v)).sort(
            (a, b) => Number(a[field]) - Number(b[field]),
          );
        },
      };
    },
    async count(): Promise<number> {
      return map.size;
    },
    async get(id: string): Promise<T | undefined> {
      const found = map.get(id);
      return found ? structuredClone(found) : undefined;
    },
    async add(item: T): Promise<string> {
      const cloned = structuredClone(item);
      map.set(cloned.id, cloned);
      return cloned.id;
    },
    async put(item: T): Promise<string> {
      const cloned = structuredClone(item);
      map.set(cloned.id, cloned);
      return cloned.id;
    },
    async bulkAdd(items: T[]): Promise<void> {
      for (const item of items) {
        const cloned = structuredClone(item);
        map.set(cloned.id, cloned);
      }
    },
    async bulkPut(items: T[]): Promise<void> {
      for (const item of items) {
        // 実ブラウザ IndexedDB と同じく Proxy が渡されるとここで DataCloneError が発生する
        const cloned = structuredClone(item);
        map.set(cloned.id, cloned);
      }
    },
    async delete(id: string): Promise<void> {
      map.delete(id);
    },
    async bulkDelete(ids: string[]): Promise<void> {
      for (const id of ids) {
        map.delete(id);
      }
    },
    async clear(): Promise<void> {
      map.clear();
    },
  };
}

function createMockDatabase(seed?: {
  accounts?: Account[];
  categories?: Category[];
  rawEvents?: RawEvent[];
  transactions?: Transaction[];
  budgets?: Budget[];
  appSettings?: AppSettings[];
  customPages?: CustomPage[];
  importMappingRules?: ImportMappingRule[];
}): MoneyKeeperDatabase {
  const customPages = seed?.customPages ?? createDefaultCustomPages(NOW);
  const dbObj = {
    accounts: createInMemoryTable<Account>(
      seed?.accounts ?? createDefaultAccounts(NOW),
    ),
    categories: createInMemoryTable<Category>(
      seed?.categories ?? createDefaultCategories(),
    ),
    rawEvents: createInMemoryTable<RawEvent>(seed?.rawEvents ?? []),
    transactions: createInMemoryTable<Transaction>(seed?.transactions ?? []),
    budgets: createInMemoryTable<Budget>(seed?.budgets ?? []),
    appSettings: createInMemoryTable<AppSettings>(
      seed?.appSettings ?? [createDefaultAppSettings(NOW, customPages)],
    ),
    customPages: createInMemoryTable<CustomPage>(customPages),
    importMappingRules: createInMemoryTable<ImportMappingRule>(
      seed?.importMappingRules ?? [],
    ),
    async transaction<T>(
      _mode: string,
      _tables: unknown[],
      callback: () => Promise<T>,
    ): Promise<T> {
      return callback();
    },
  };
  return dbObj as unknown as MoneyKeeperDatabase;
}

function createMemoryStorage(): SettingsStorageLike {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, val) => {
      store.set(key, val);
    },
  };
}

function createSettingsForMockDb(
  mockDb: MoneyKeeperDatabase,
): SettingsStateClass {
  const persistence: SettingsPersistenceAdapter = {
    async initializeDatabase() {},
    async getAppSettings() {
      return mockDb.appSettings.get("default");
    },
    async putAppSettings(settings) {
      await mockDb.appSettings.put(settings);
    },
    async getCustomPages() {
      return mockDb.customPages.orderBy("sortOrder").toArray();
    },
  };
  return new SettingsStateCtor({
    storage: createMemoryStorage(),
    persistence,
  });
}

let LedgerStateCtor: typeof LedgerStateClass;
let SettingsStateCtor: typeof SettingsStateClass;
let TransactionModalStateCtor: typeof TransactionModalStateClass;
let sharedLedgerState: LedgerStateClass;
let safeDeepClone: typeof safeDeepCloneFn;
let reorderAccountList: typeof reorderAccountListFn;

beforeAll(async () => {
  ensureSvelteRuneModuleLoader();
  const settingsMod = await import("../src/states/settingsState.svelte");
  const ledgerMod = await import("../src/states/ledgerState.svelte");
  const modalMod = await import("../src/states/transactionModal.svelte");

  SettingsStateCtor = settingsMod.SettingsState;
  LedgerStateCtor = ledgerMod.LedgerState;
  sharedLedgerState = ledgerMod.ledgerState;
  safeDeepClone = ledgerMod.safeDeepClone;
  reorderAccountList = ledgerMod.reorderAccountList;
  TransactionModalStateCtor = modalMod.TransactionModalState;
});

describe("[MK-01] Svelte 5 Proxy × structuredClone / Dexie 書込クラッシュ回帰", () => {
  test("Proxy で深くラップした RawEvent[] を commitImportedRawEvents へ渡してもクラッシュせず保存できる", async () => {
    const mockDb = createMockDatabase();
    const settings = createSettingsForMockDb(mockDb);
    await settings.init();
    const ledger = new LedgerStateCtor({ database: mockDb, settings });
    await ledger.init();

    const innerPayloadProxy = new Proxy(
      {
        presetId: "generic",
        categoryHint: "食費",
        nested: new Proxy({ ok: true }, {}),
      },
      {},
    );
    const rawEventProxy = new Proxy<RawEvent>(
      {
        id: "raw-proxy-1",
        source: "csv",
        externalId: "csv-proxy-1",
        importedAt: NOW,
        occurredDate: "2026-12-08",
        amount: -1280,
        description: "プロキシ経由インポート",
        payee: "カフェ",
        accountId: ledger.accounts[0].id,
        payload: innerPayloadProxy,
      },
      {},
    );
    const proxiedArray = new Proxy<RawEvent[]>([rawEventProxy], {});

    // 通常の structuredClone は Proxy で確実に失敗する前提を確認
    expect(() => structuredClone(proxiedArray)).toThrow();

    // safeDeepClone と commitImportedRawEvents は 100% クラッシュせず保存完了する
    const cloned = safeDeepClone(proxiedArray);
    expect(cloned[0]?.id).toBe("raw-proxy-1");

    const preview = await ledger.commitImportedRawEvents(proxiedArray);
    expect(preview.acceptedRawEvents.length).toBe(1);
    expect(preview.transactionsToCreate.length).toBe(1);
    expect(ledger.rawEvents.length).toBe(1);
    expect(ledger.transactions.length).toBe(1);
    expect(ledger.transactions[0]?.categoryId).toBe("cat-exp-food");
  });
});

describe("[MK-03] バックアップ復元前の PIN 必須検証強制", () => {
  test("PIN ロックが設定されている場合、未入力または誤った PIN では restoreFromBackupJson が拒否され DB は破壊されない", async () => {
    const pinRecord = await createPinRecord("2580");
    const mockDb = createMockDatabase({
      appSettings: [{ ...createDefaultAppSettings(NOW), ...pinRecord }],
    });
    const settings = createSettingsForMockDb(mockDb);
    await settings.init();
    expect(await settings.unlockApp("2580")).toBe(true);

    const ledger = new LedgerStateCtor({ database: mockDb, settings });
    await ledger.init();

    // PIN 無しの悪意ある（または別端末の）バックアップ JSON を用意
    const backupWithoutPin = serializeBackupJson(
      {
        accounts: createDefaultAccounts(NOW),
        categories: createDefaultCategories(),
        rawEvents: [],
        transactions: [],
        budgets: [],
        appSettings: [createDefaultAppSettings(NOW)],
        customPages: createDefaultCustomPages(NOW),
      },
      NOW,
    );

    // PIN 未指定および誤 PIN では例外拒否され、既存 PIN ハッシュが保護される
    await expect(
      ledger.restoreFromBackupJson(backupWithoutPin),
    ).rejects.toThrow();
    await expect(
      ledger.restoreFromBackupJson(backupWithoutPin, { currentPin: "0000" }),
    ).rejects.toThrow();
    expect(settings.hasPinConfigured).toBe(true);

    // 正しい現在 PIN を渡した場合のみ復元が許可される
    const restored = await ledger.restoreFromBackupJson(backupWithoutPin, {
      currentPin: "2580",
    });
    expect(restored.accounts).toBe(4);
    expect(settings.hasPinConfigured).toBe(false);
  });
});

describe("[MK-04] 既存取引編集時のアーカイブ口座・未分類カテゴリ維持", () => {
  test("openEdit でアーカイブ済み accountId / toAccountId および未分類カテゴリを上書きせず維持する", () => {
    const accounts: Account[] = [
      {
        id: "acc-active-1",
        name: "現金",
        type: "cash",
        initialBalance: 0,
        sortOrder: 0,
        archived: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "acc-archived-from",
        name: "旧銀行",
        type: "bank",
        initialBalance: 0,
        sortOrder: 1,
        archived: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "acc-archived-to",
        name: "旧電子マネー",
        type: "emoney",
        initialBalance: 0,
        sortOrder: 2,
        archived: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    const categories = createDefaultCategories();

    sharedLedgerState.accounts = accounts;
    sharedLedgerState.categories = categories;

    const modal = new TransactionModalStateCtor();

    // 1. アーカイブ済み口座 ＋ 未分類カテゴリ（categoryId: undefined）の支出取引
    const archivedUncategorizedExpense: Transaction = {
      id: "tx-edit-1",
      date: "2026-12-01",
      type: "expense",
      amount: 1500,
      accountId: "acc-archived-from",
      categoryId: undefined,
      payee: "旧店舗",
      description: "未分類メモ",
      rawEventIds: [],
      createdAt: NOW,
      updatedAt: NOW,
    };

    modal.openEdit(archivedUncategorizedExpense);
    expect(modal.accountId).toBe("acc-archived-from");
    expect(modal.categoryId).toBe("");
    expect(
      modal.availableAccounts.some((a) => a.id === "acc-archived-from"),
    ).toBe(true);

    // 2. アーカイブ済み振替元・振替先の振替取引
    const archivedTransfer: Transaction = {
      id: "tx-edit-2",
      date: "2026-12-02",
      type: "transfer",
      amount: 5000,
      accountId: "acc-archived-from",
      toAccountId: "acc-archived-to",
      payee: "振替",
      description: "",
      rawEventIds: [],
      createdAt: NOW,
      updatedAt: NOW,
    };

    modal.openEdit(archivedTransfer);
    expect(modal.accountId).toBe("acc-archived-from");
    expect(modal.toAccountId).toBe("acc-archived-to");
    expect(
      modal.availableAccounts.some((a) => a.id === "acc-archived-from"),
    ).toBe(true);
    expect(
      modal.availableToAccounts.some((a) => a.id === "acc-archived-to"),
    ).toBe(true);
  });
});

describe("[MK-11][MK-19] アーカイブ非表示時の口座並び替え・予算 upsert 重複防止", () => {
  test("[MK-11] アーカイブ口座を非表示にした状態でも隣接表示口座と 1 回で正しく入れ替わる", () => {
    const accounts: Account[] = [
      {
        id: "a1",
        name: "現金",
        type: "cash",
        initialBalance: 0,
        sortOrder: 0,
        archived: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "a-arch",
        name: "解約口座",
        type: "bank",
        initialBalance: 0,
        sortOrder: 1,
        archived: true,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "a2",
        name: "メイン銀行",
        type: "bank",
        initialBalance: 0,
        sortOrder: 2,
        archived: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    const movedUp = reorderAccountList(accounts, "a2", "up", true, NOW);
    expect(movedUp?.map((a) => a.id)).toEqual(["a2", "a-arch", "a1"]);
    expect(movedUp?.map((a) => a.sortOrder)).toEqual([0, 1, 2]);

    const movedBackDown = reorderAccountList(
      movedUp ?? [],
      "a2",
      "down",
      true,
      NOW,
    );
    expect(movedBackDown?.map((a) => a.id)).toEqual(["a1", "a-arch", "a2"]);
  });

  test("[MK-19] saveBudget が同一 (yearMonth, categoryId) の重複レコードを作らず既存予算を upsert 更新する", async () => {
    const mockDb = createMockDatabase();
    const settings = createSettingsForMockDb(mockDb);
    await settings.init();
    const ledger = new LedgerStateCtor({ database: mockDb, settings });
    await ledger.init();

    const first = await ledger.saveBudget({
      categoryId: "cat-exp-food",
      yearMonth: "2026-12",
      limitAmount: 30_000,
    });
    const second = await ledger.saveBudget({
      categoryId: "cat-exp-food",
      yearMonth: "2026-12",
      limitAmount: 45_000,
    });

    expect(second.id).toBe(first.id);
    expect(second.limitAmount).toBe(45_000);
    expect(ledger.budgets.length).toBe(1);

    // 全体予算（undefined, undefined）同士も重複せず上書き更新される
    const overall1 = await ledger.saveBudget({ limitAmount: 100_000 });
    const overall2 = await ledger.saveBudget({ limitAmount: 120_000 });
    expect(overall2.id).toBe(overall1.id);
    expect(overall2.limitAmount).toBe(120_000);
    expect(ledger.budgets.length).toBe(2);
  });

  test("カスタムページの保存・削除でメニュー項目が自動同期され、初期ホームパスが解決される", async () => {
    const mockDb = createMockDatabase();
    const settings = createSettingsForMockDb(mockDb);
    await settings.init();
    const ledger = new LedgerStateCtor({ database: mockDb, settings });
    await ledger.init();

    expect(ledger.getDefaultHomePagePath()).toBe("pages/home");

    const created = await ledger.saveCustomPage({
      title: "旅行予算",
      slug: "trip",
      icon: "flight",
      widgets: [
        {
          id: "w-1",
          title: "メモ",
          span: "full",
          markdown: "残高: {{総残高}}",
          sortOrder: 0,
          enabled: true,
        },
      ],
    });
    expect(
      settings.menuLayout.items.some(
        (i) => i.id === `page:${created.id}` && i.path === "pages/trip",
      ),
    ).toBe(true);

    await ledger.deleteCustomPage(created.id);
    expect(
      settings.menuLayout.items.some((i) => i.id === `page:${created.id}`),
    ).toBe(false);
  });
});
