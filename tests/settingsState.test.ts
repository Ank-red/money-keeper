import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileModule } from "svelte/compiler";
import { createDefaultAppSettings } from "../src/core/db";
import { createPinRecord } from "../src/core/pinLock";
import type { AppSettings } from "../src/core/types";
import type {
  SettingsPersistenceAdapter,
  SettingsState as SettingsStateClass,
  SettingsStorageLike,
} from "../src/states/settingsState.svelte";

const PLUGIN_GUARD_KEY = "__mkSvelteModulePluginRegistered";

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

function createMemoryStorage(
  initial: Record<string, string> = {},
): SettingsStorageLike & { dump(): Record<string, string> } {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
    dump(): Record<string, string> {
      return Object.fromEntries(store.entries());
    },
  };
}

function createMemoryPersistence(initialSettings?: AppSettings): {
  adapter: SettingsPersistenceAdapter;
  getStored(): AppSettings | undefined;
  setStored(next: AppSettings | undefined): void;
} {
  let stored: AppSettings | undefined = initialSettings
    ? structuredClone(initialSettings)
    : undefined;

  return {
    adapter: {
      async initializeDatabase(): Promise<void> {
        if (!stored) {
          stored = createDefaultAppSettings();
        }
      },
      async getAppSettings(): Promise<AppSettings | undefined> {
        return stored ? structuredClone(stored) : undefined;
      },
      async putAppSettings(settings: AppSettings): Promise<void> {
        stored = structuredClone(settings);
      },
    },
    getStored(): AppSettings | undefined {
      return stored ? structuredClone(stored) : undefined;
    },
    setStored(next: AppSettings | undefined): void {
      stored = next ? structuredClone(next) : undefined;
    },
  };
}

let SettingsStateCtor: typeof SettingsStateClass;
let CACHE_KEY_PIN_ENABLED_VALUE: string;

beforeAll(async () => {
  ensureSvelteRuneModuleLoader();
  const mod = await import("../src/states/settingsState.svelte");
  SettingsStateCtor = mod.SettingsState;
  CACHE_KEY_PIN_ENABLED_VALUE = mod.CACHE_KEY_PIN_ENABLED;
});

describe("settingsState: PIN 起動ロックと軽量キャッシュ同期", () => {
  test("コンストラクタで mk:pin-enabled キャッシュから初期ロック状態を同期決定する", () => {
    expect(CACHE_KEY_PIN_ENABLED_VALUE).toBe("mk:pin-enabled");

    const lockedState = new SettingsStateCtor({
      storage: createMemoryStorage({ [CACHE_KEY_PIN_ENABLED_VALUE]: "1" }),
      persistence: createMemoryPersistence().adapter,
    });
    expect(lockedState.isLocked).toBe(true);
    expect(lockedState.initialized).toBe(false);

    const unlockedByZero = new SettingsStateCtor({
      storage: createMemoryStorage({ [CACHE_KEY_PIN_ENABLED_VALUE]: "0" }),
      persistence: createMemoryPersistence().adapter,
    });
    expect(unlockedByZero.isLocked).toBe(false);
    expect(unlockedByZero.initialized).toBe(false);

    const unlockedByEmpty = new SettingsStateCtor({
      storage: createMemoryStorage(),
      persistence: createMemoryPersistence().adapter,
    });
    expect(unlockedByEmpty.isLocked).toBe(false);
    expect(unlockedByEmpty.initialized).toBe(false);

    const unlockedByInvalid = new SettingsStateCtor({
      storage: createMemoryStorage({ [CACHE_KEY_PIN_ENABLED_VALUE]: "true" }),
      persistence: createMemoryPersistence().adapter,
    });
    expect(unlockedByInvalid.isLocked).toBe(false);

    const throwingStorage: SettingsStorageLike = {
      getItem(): string | null {
        throw new Error("storage blocked");
      },
      setItem(): void {
        throw new Error("storage blocked");
      },
    };
    const safeFallbackState = new SettingsStateCtor({
      storage: throwingStorage,
      persistence: createMemoryPersistence().adapter,
    });
    expect(safeFallbackState.isLocked).toBe(false);
  });

  test("DB ロード前後の状態整合: キャッシュ有効かつ DB に PIN ありなら終始ロック維持", async () => {
    const pinRecord = await createPinRecord("2580");
    const dbSettings: AppSettings = {
      ...createDefaultAppSettings(),
      ...pinRecord,
    };
    const storage = createMemoryStorage({
      [CACHE_KEY_PIN_ENABLED_VALUE]: "1",
    });
    const persistence = createMemoryPersistence(dbSettings);
    const state = new SettingsStateCtor({
      storage,
      persistence: persistence.adapter,
    });

    // 起動直後（init 完了前）の 1 フレーム目からロック画面になる
    expect(state.isLocked).toBe(true);
    expect(state.initialized).toBe(false);

    await state.init();

    expect(state.initialized).toBe(true);
    expect(state.isLocked).toBe(true);
    expect(state.hasPinConfigured).toBe(true);
    expect(storage.getItem(CACHE_KEY_PIN_ENABLED_VALUE)).toBe("1");
  });

  test("エッジケース: localStorage 空で DB に PIN がある場合、init 完了まで未初期化ガードし完了時に即ロック＋キャッシュ修復する", async () => {
    const pinRecord = await createPinRecord("4321");
    const dbSettings: AppSettings = {
      ...createDefaultAppSettings(),
      ...pinRecord,
    };
    const storage = createMemoryStorage();
    const persistence = createMemoryPersistence(dbSettings);
    const state = new SettingsStateCtor({
      storage,
      persistence: persistence.adapter,
    });

    // localStorage が空なのでコンストラクタ時点では false だが、initialized === false のため app-shell は露出しない
    expect(state.isLocked).toBe(false);
    expect(state.initialized).toBe(false);

    await state.init();

    // init 完了と同時に isLocked === true へ切り替わり、キャッシュも "1" へ修復される
    expect(state.isLocked).toBe(true);
    expect(state.initialized).toBe(true);
    expect(state.hasPinConfigured).toBe(true);
    expect(storage.getItem(CACHE_KEY_PIN_ENABLED_VALUE)).toBe("1");
  });

  test("エッジケース: localStorage に古い '1' が残っていても DB に PIN が無ければ init 後に自動解除＋キャッシュ補正する", async () => {
    const storage = createMemoryStorage({
      [CACHE_KEY_PIN_ENABLED_VALUE]: "1",
    });
    const persistence = createMemoryPersistence(createDefaultAppSettings());
    const state = new SettingsStateCtor({
      storage,
      persistence: persistence.adapter,
    });

    expect(state.isLocked).toBe(true);
    expect(state.initialized).toBe(false);

    await state.init();

    expect(state.initialized).toBe(true);
    expect(state.isLocked).toBe(false);
    expect(state.hasPinConfigured).toBe(false);
    expect(storage.getItem(CACHE_KEY_PIN_ENABLED_VALUE)).toBe("0");
  });

  test("setupPin / changePin / disablePin でキャッシュが同期され、PIN 本体やハッシュを localStorage へ保存しない", async () => {
    const storage = createMemoryStorage();
    const persistence = createMemoryPersistence(createDefaultAppSettings());
    const state = new SettingsStateCtor({
      storage,
      persistence: persistence.adapter,
    });

    await state.init();
    expect(storage.getItem(CACHE_KEY_PIN_ENABLED_VALUE)).toBe("0");

    // 1. PIN 新規設定
    await state.setupPin("2580");
    expect(state.hasPinConfigured).toBe(true);
    expect(state.isLocked).toBe(false);
    expect(storage.getItem(CACHE_KEY_PIN_ENABLED_VALUE)).toBe("1");

    // localStorage には真偽値フラグ ("1"/"0") のみ保存され、PIN 本体・ハッシュ・ソルトは一切入らない
    const dumpedValues = Object.values(storage.dump()).join("\n");
    expect(dumpedValues).not.toContain("2580");
    expect(dumpedValues).not.toContain(state.pinHash ?? "__none__");
    expect(dumpedValues).not.toContain(state.pinSalt ?? "__none__");

    // 2. ロック・アンロック・PIN 変更
    state.lockNow();
    expect(state.isLocked).toBe(true);
    expect(await state.unlockApp("0000")).toBe(false);
    expect(state.isLocked).toBe(true);
    expect(await state.unlockApp("2580")).toBe(true);
    expect(state.isLocked).toBe(false);

    expect(await state.changePin("0000", "9876")).toBe(false);
    expect(await state.changePin("2580", "9876")).toBe(true);
    expect(storage.getItem(CACHE_KEY_PIN_ENABLED_VALUE)).toBe("1");

    // 3. 誤った PIN での解除失敗時はキャッシュも設定も維持される
    expect(await state.disablePin("2580")).toBe(false);
    expect(state.hasPinConfigured).toBe(true);
    expect(storage.getItem(CACHE_KEY_PIN_ENABLED_VALUE)).toBe("1");

    // 4. 正しい PIN で解除すると DB 側もキャッシュ側も "0" になる
    expect(await state.disablePin("9876")).toBe(true);
    expect(state.hasPinConfigured).toBe(false);
    expect(state.isLocked).toBe(false);
    expect(storage.getItem(CACHE_KEY_PIN_ENABLED_VALUE)).toBe("0");
    expect(persistence.getStored()?.pinHash).toBeUndefined();
  });

  test("reloadFromDatabase（バックアップ復元相当）で DB 側の PIN 有無とキャッシュ・ロック状態が同期する", async () => {
    const storage = createMemoryStorage();
    const persistence = createMemoryPersistence(createDefaultAppSettings());
    const state = new SettingsStateCtor({
      storage,
      persistence: persistence.adapter,
    });

    await state.init();
    expect(storage.getItem(CACHE_KEY_PIN_ENABLED_VALUE)).toBe("0");

    // バックアップ復元で PIN あり設定へ置換された場合
    const pinRecord = await createPinRecord("1357");
    persistence.setStored({
      ...createDefaultAppSettings(),
      ...pinRecord,
    });
    await state.reloadFromDatabase();
    expect(state.hasPinConfigured).toBe(true);
    expect(storage.getItem(CACHE_KEY_PIN_ENABLED_VALUE)).toBe("1");

    // ロック中に PIN なし設定へ再置換された場合
    state.lockNow();
    expect(state.isLocked).toBe(true);
    persistence.setStored(createDefaultAppSettings());
    await state.reloadFromDatabase();
    expect(state.hasPinConfigured).toBe(false);
    expect(state.isLocked).toBe(false);
    expect(storage.getItem(CACHE_KEY_PIN_ENABLED_VALUE)).toBe("0");
  });

  test("[MK-03] 5 回連続失敗で 30 秒ロックアウト・永続化され、成功時にリセットされる", async () => {
    const pinRecord = await createPinRecord("2580");
    let nowMs = 1_700_000_000_000;
    const storage = createMemoryStorage();
    const persistence = createMemoryPersistence({
      ...createDefaultAppSettings(),
      ...pinRecord,
    });
    const state = new SettingsStateCtor({
      storage,
      persistence: persistence.adapter,
      now: () => nowMs,
    });

    await state.init();
    expect(state.isLocked).toBe(true);

    // 4 回失敗まではロックアウトされない
    for (let i = 0; i < 4; i++) {
      expect(await state.unlockApp("9999")).toBe(false);
      expect(state.isPinLockedOut()).toBe(false);
    }

    // 5 回目失敗で 30 秒ロックアウト発動
    expect(await state.unlockApp("9999")).toBe(false);
    expect(state.isPinLockedOut()).toBe(true);
    expect(state.getPinLockoutRemainingSeconds()).toBe(30);
    expect(storage.getItem("mk:pin-lockout")).not.toBeNull();

    // クールダウン中は正しい PIN でも拒否される
    nowMs += 10_000;
    expect(state.getPinLockoutRemainingSeconds()).toBe(20);
    expect(await state.unlockApp("2580")).toBe(false);
    expect(state.isLocked).toBe(true);

    // 別インスタンス再起動後もストレージからロックアウト状態を引き継ぐ
    const reloaded = new SettingsStateCtor({
      storage,
      persistence: persistence.adapter,
      now: () => nowMs,
    });
    await reloaded.init();
    expect(reloaded.isPinLockedOut()).toBe(true);
    expect(reloaded.getPinLockoutRemainingSeconds()).toBe(20);

    // クールダウン経過後に正しい PIN で解除され、失敗カウンタもリセットされる
    nowMs += 20_000;
    expect(reloaded.isPinLockedOut()).toBe(false);
    expect(await reloaded.unlockApp("2580")).toBe(true);
    expect(reloaded.isLocked).toBe(false);
    expect(reloaded.pinLockout.failedAttempts).toBe(0);
    expect(reloaded.pinLockout.lockedUntilMs).toBe(0);
  });

  test("[MK-03] applySettings が範囲外の pinIterations を厳格拒否する", () => {
    const state = new SettingsStateCtor({
      storage: createMemoryStorage(),
      persistence: createMemoryPersistence().adapter,
    });
    expect(() =>
      state.applySettings(
        {
          ...createDefaultAppSettings(),
          pinHash: "abc",
          pinSalt: "def",
          pinIterations: 1,
        },
        false,
      ),
    ).toThrow();
    expect(() =>
      state.applySettings(
        {
          ...createDefaultAppSettings(),
          pinHash: "abc",
          pinSalt: "def",
          pinIterations: 1_000_000_000,
        },
        false,
      ),
    ).toThrow();
  });

  test("3系統メニューの最後の1系統オフを拒否し、設定導線0件への変更も自動保護する", async () => {
    const persistence = createMemoryPersistence(createDefaultAppSettings());
    const state = new SettingsStateCtor({
      storage: createMemoryStorage(),
      persistence: persistence.adapter,
    });
    await state.init();

    // 初期状態は下タブバー・左ドロワーが ON、右ドロワーが OFF
    await state.setMenuSystemEnabled("leftDrawer", false);
    expect(state.menuLayout.enableLeftDrawer).toBe(false);
    expect(state.menuLayout.enableTabBar).toBe(true);

    // 最後の 1 系統（下タブバー）を OFF にしようとすると拒否される
    await expect(state.setMenuSystemEnabled("tabBar", false)).rejects.toThrow();
    expect(state.menuLayout.enableTabBar).toBe(true);

    // 唯一の有効系統（下タブバー）で settings を OFF にしても締め出し防止により ON が維持される
    await state.updateMenuItem("settings", {
      showInTabBar: false,
      showInLeftDrawer: false,
      showInRightDrawer: false,
    });
    const settingsItem = state.menuLayout.items.find(
      (item) => item.id === "settings",
    );
    expect(settingsItem?.showInTabBar).toBe(true);
  });
});
