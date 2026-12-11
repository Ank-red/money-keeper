/**
 * アプリ設定状態管理（Svelte 5 Runes）
 *
 * テーマカラー・テーマモード（`auto | light | dark`）・動きの軽減（`auto | on | off`）・
 * サニタイズ済みカスタム CSS・メニューレイアウト設定・PBKDF2 PIN ロックを Dexie v2 に永続化する。
 */

import {
  type CssSanitizeResult,
  sanitizeCustomCss,
} from "../core/cssSanitizer";
import {
  createDefaultAppSettings,
  createDefaultCustomPages,
  createDefaultMenuLayoutConfig,
  db,
  initializeDatabase,
  sanitizeAppSettings,
  validateAndNormalizeMenuLayout,
} from "../core/db";
import {
  CACHE_KEY_PIN_LOCKOUT,
  createEmptyPinLockoutState,
  createPinRecord,
  getPinLockoutRemainingSeconds,
  isValidPinIterations,
  parsePinLockoutState,
  type PinLockoutState,
  recordPinFailure,
  serializePinLockoutState,
  verifyPin,
} from "../core/pinLock";
import {
  type AppSettings,
  type CustomPage,
  DEFAULT_SETTINGS_ID,
  DEFAULT_THEME_COLOR,
  type MenuLayoutConfig,
  type MenuLayoutItem,
  type ReducedMotionSetting,
  type ThemeModeSetting,
} from "../core/types";

/** テーマモード初期描画ちらつき防止用の軽量キャッシュキー */
const CACHE_KEY_THEME_COLOR = "mk:theme-color";
const CACHE_KEY_THEME_MODE = "mk:theme-mode";
const CACHE_KEY_REDUCED_MOTION = "mk:reduced-motion";
/** PIN ロック有効時の起動直後チラつき防止用の軽量真偽値フラグキャッシュキー */
export const CACHE_KEY_PIN_ENABLED = "mk:pin-enabled";
const CUSTOM_CSS_STYLE_ELEMENT_ID = "mk-custom-css";

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/** localStorage 互換の最小ストレージ抽象 */
export interface SettingsStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Dexie 設定永続化の最小アダプター（ユニットテストでの差し替え用） */
export interface SettingsPersistenceAdapter {
  initializeDatabase(): Promise<void>;
  getAppSettings(): Promise<AppSettings | undefined>;
  putAppSettings(settings: AppSettings): Promise<void>;
  getCustomPages?(): Promise<CustomPage[]>;
}

/** SettingsState 生成時のオプショナル依存注入 */
export interface SettingsStateOptions {
  storage?: SettingsStorageLike | null;
  persistence?: SettingsPersistenceAdapter;
  now?: () => number;
}

const DEFAULT_PERSISTENCE: SettingsPersistenceAdapter = {
  initializeDatabase: () => initializeDatabase(),
  getAppSettings: () => db.appSettings.get(DEFAULT_SETTINGS_ID),
  putAppSettings: async (settings) => {
    await db.appSettings.put(settings);
  },
  getCustomPages: () => db.customPages.orderBy("sortOrder").toArray(),
};

/** アプリ全体の設定プリセットカラー定義 */
export interface ThemeColorPreset {
  hex: string;
  name: string;
  emoji: string;
}

/** 設定画面で提供するカラープリセット一覧 */
export const THEME_COLOR_PRESETS: readonly ThemeColorPreset[] = [
  { hex: "#804040", name: "臙脂", emoji: "🫘" },
  { hex: "#f0908d", name: "薄紅", emoji: "🍓" },
  { hex: "#ee7800", name: "橙色", emoji: "🍊" },
  { hex: "#f5e56b", name: "刈安色", emoji: "🍋" },
  { hex: "#aacf53", name: "萌黄", emoji: "🍈" },
  { hex: "#3b7960", name: "木賊色", emoji: "🌿" },
  { hex: "#1e50a2", name: "瑠璃色", emoji: "🫐" },
  { hex: "#a59aca", name: "藤紫", emoji: "🍇" },
];

function resolveStorage(
  override?: SettingsStorageLike | null,
): SettingsStorageLike | undefined {
  if (override === null) {
    return undefined;
  }
  if (override !== undefined) {
    return override;
  }
  return typeof localStorage !== "undefined" ? localStorage : undefined;
}

function readSafeStorage(
  key: string,
  override?: SettingsStorageLike | null,
): string | null {
  try {
    return resolveStorage(override)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeSafeStorage(
  key: string,
  value: string,
  override?: SettingsStorageLike | null,
): void {
  try {
    resolveStorage(override)?.setItem(key, value);
  } catch {
    // ストレージ制限環境ではキャッシュ書き込みを無視する
  }
}

function hasPinCredentials(state: {
  pinHash?: string;
  pinSalt?: string;
  pinIterations?: number;
}): boolean {
  return Boolean(
    state.pinHash && state.pinSalt && isValidPinIterations(state.pinIterations),
  );
}

/** 重要操作前の PIN 検証結果 */
export interface PinVerificationActionResult {
  ok: boolean;
  lockoutRemainingSeconds: number;
  error?: string;
}

function parseThemeMode(raw: string | null): ThemeModeSetting {
  if (raw === "light" || raw === "dark" || raw === "auto") {
    return raw;
  }
  return "auto";
}

function parseReducedMotion(raw: string | null): ReducedMotionSetting {
  if (raw === "on" || raw === "off" || raw === "auto") {
    return raw;
  }
  return "auto";
}

function getSystemDarkPreference(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) {
    return false;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function getSystemReducedMotionPreference(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** テーマ・アクセシビリティ・カスタム CSS・メニュー・PIN ロックのリアクティブ状態クラス */
export class SettingsState {
  themeColor = $state<string>(DEFAULT_THEME_COLOR);
  themeMode = $state<ThemeModeSetting>("auto");
  reducedMotion = $state<ReducedMotionSetting>("auto");
  customCss = $state<string>("");
  menuLayout = $state<MenuLayoutConfig>(createDefaultMenuLayoutConfig());
  pinHash = $state<string | undefined>(undefined);
  pinSalt = $state<string | undefined>(undefined);
  pinIterations = $state<number | undefined>(undefined);
  isLocked = $state<boolean>(false);
  isMenuEditUnlocked = $state<boolean>(false);
  pinLockout = $state<PinLockoutState>(createEmptyPinLockoutState());

  systemPrefersDark = $state<boolean>(getSystemDarkPreference());
  systemPrefersReducedMotion = $state<boolean>(
    getSystemReducedMotionPreference(),
  );
  initialized = $state<boolean>(false);

  private listenersBound = false;
  private syncedCustomPages: CustomPage[] = createDefaultCustomPages();
  private readonly storageOverride: SettingsStorageLike | null | undefined;
  private readonly persistence: SettingsPersistenceAdapter;
  private readonly nowProvider: () => number;

  /** 実際に画面へ適用されているテーマモード（`light` または `dark`） */
  readonly resolvedThemeMode = $derived<"light" | "dark">(
    this.themeMode === "auto"
      ? this.systemPrefersDark
        ? "dark"
        : "light"
      : this.themeMode,
  );

  /** 実際に画面へ適用されている動き軽減の有効状態 */
  readonly resolvedReducedMotion = $derived<boolean>(
    this.reducedMotion === "auto"
      ? this.systemPrefersReducedMotion
      : this.reducedMotion === "on",
  );

  /** PIN ロックが設定済みかどうか */
  readonly hasPinConfigured = $derived<boolean>(hasPinCredentials(this));

  /** メニュー設定編集が PIN で保護ロックされているか */
  readonly isMenuEditingLocked = $derived<boolean>(
    this.hasPinConfigured &&
      this.menuLayout.lockMenuEditingWithPin &&
      !this.isMenuEditUnlocked,
  );

  /** 下タブバーに表示する有効メニュー項目（表示順） */
  readonly tabBarMenuItems = $derived<MenuLayoutItem[]>(
    [...this.menuLayout.items]
      .filter((item) => item.showInTabBar)
      .sort((a, b) => a.sortOrder - b.sortOrder),
  );

  /** 左ドロワーに表示する有効メニュー項目（表示順） */
  readonly leftDrawerMenuItems = $derived<MenuLayoutItem[]>(
    [...this.menuLayout.items]
      .filter((item) => item.showInLeftDrawer)
      .sort((a, b) => a.sortOrder - b.sortOrder),
  );

  /** 右ドロワーに表示する有効メニュー項目（表示順） */
  readonly rightDrawerMenuItems = $derived<MenuLayoutItem[]>(
    [...this.menuLayout.items]
      .filter((item) => item.showInRightDrawer)
      .sort((a, b) => a.sortOrder - b.sortOrder),
  );

  constructor(options?: SettingsStateOptions) {
    this.storageOverride = options?.storage;
    this.persistence = options?.persistence ?? DEFAULT_PERSISTENCE;
    this.nowProvider = options?.now ?? (() => Date.now());

    const cachedColor = readSafeStorage(
      CACHE_KEY_THEME_COLOR,
      this.storageOverride,
    );
    if (cachedColor && HEX_COLOR_PATTERN.test(cachedColor)) {
      this.themeColor = cachedColor;
    }
    this.themeMode = parseThemeMode(
      readSafeStorage(CACHE_KEY_THEME_MODE, this.storageOverride),
    );
    this.reducedMotion = parseReducedMotion(
      readSafeStorage(CACHE_KEY_REDUCED_MOTION, this.storageOverride),
    );
    // PIN 本体・ハッシュは保存せず、有効フラグのみで起動直後のロック状態を同期初期化する
    this.isLocked =
      readSafeStorage(CACHE_KEY_PIN_ENABLED, this.storageOverride) === "1";
    this.pinLockout = parsePinLockoutState(
      readSafeStorage(CACHE_KEY_PIN_LOCKOUT, this.storageOverride),
    );
  }

  /**
   * 起動時の設定読込エイリアス（`init()` と同一処理）
   */
  async load(): Promise<void> {
    await this.init();
  }

  /**
   * 外部取得した `AppSettings` を厳格検証した上でリアクティブ状態へ適用する
   */
  applySettings(
    rawSettings: Partial<AppSettings> | undefined,
    applyInitialLock: boolean,
    customPages?: readonly CustomPage[],
  ): void {
    if (
      rawSettings?.pinIterations !== undefined &&
      !isValidPinIterations(rawSettings.pinIterations)
    ) {
      throw new Error(
        "PIN の反復回数（pinIterations）が許容範囲外のため設定を適用できません。",
      );
    }

    if (customPages) {
      this.syncedCustomPages = customPages.map((p) => ({
        ...p,
        widgets: p.widgets.map((w) => ({ ...w })),
      }));
    }

    const stored = rawSettings
      ? sanitizeAppSettings(rawSettings, this.syncedCustomPages)
      : createDefaultAppSettings(undefined, this.syncedCustomPages);

    this.themeColor = HEX_COLOR_PATTERN.test(stored.themeColor)
      ? stored.themeColor
      : DEFAULT_THEME_COLOR;
    this.themeMode = stored.themeMode;
    this.reducedMotion = stored.reducedMotion;
    this.customCss = sanitizeCustomCss(stored.customCss).css;
    this.menuLayout = validateAndNormalizeMenuLayout(
      stored.menuLayout,
      this.syncedCustomPages,
    );
    this.pinHash = stored.pinHash;
    this.pinSalt = stored.pinSalt;
    this.pinIterations = stored.pinIterations;

    const pinEnabled = hasPinCredentials(this);
    if (applyInitialLock) {
      this.isLocked = pinEnabled;
      this.isMenuEditUnlocked = false;
    } else if (!pinEnabled) {
      this.isLocked = false;
      this.isMenuEditUnlocked = false;
    }

    this.syncLightweightCache();
    this.applyReducedMotionToDom();
    this.applyCustomCssToDom();
  }

  /**
   * Dexie から設定を読み込み、DOM（BeerCSS / meta theme-color / reduced-motion / customCss）および
   * OS メディアクエリ監視を初期化する
   */
  async init(): Promise<void> {
    this.bindMediaListeners();
    this.applyReducedMotionToDom();
    await this.applyThemeToDom();

    await this.persistence.initializeDatabase();
    await this.loadFromDatabase(true);
    this.initialized = true;
  }

  /** バックアップ復元後などに Dexie から設定を再読込し即時反映する */
  async reloadFromDatabase(): Promise<void> {
    await this.loadFromDatabase(false);
  }

  private async loadFromDatabase(applyInitialLock: boolean): Promise<void> {
    const [storedRaw, pages] = await Promise.all([
      this.persistence.getAppSettings(),
      this.persistence.getCustomPages
        ? this.persistence.getCustomPages()
        : Promise.resolve(undefined),
    ]);
    const safeRaw =
      storedRaw &&
      storedRaw.pinIterations !== undefined &&
      !isValidPinIterations(storedRaw.pinIterations)
        ? {
            ...storedRaw,
            pinHash: undefined,
            pinSalt: undefined,
            pinIterations: undefined,
          }
        : storedRaw;
    this.applySettings(safeRaw, applyInitialLock, pages);
    await this.applyThemeToDom();
  }

  /** ユーザーテーマカラーを更新し永続化する */
  async setThemeColor(hex: string): Promise<void> {
    const normalized = hex.trim();
    if (!HEX_COLOR_PATTERN.test(normalized)) {
      return;
    }
    this.themeColor = normalized;
    this.syncLightweightCache();
    await this.applyThemeToDom();
    await this.persist();
  }

  /** テーマモード設定（`auto | light | dark`）を更新し永続化する */
  async setThemeMode(mode: ThemeModeSetting): Promise<void> {
    this.themeMode = mode;
    this.syncLightweightCache();
    await this.applyThemeToDom();
    await this.persist();
  }

  /** 現在の表示モードからライト／ダークをトグル切替して永続化する */
  async toggleLightDark(): Promise<void> {
    const nextMode: ThemeModeSetting =
      this.resolvedThemeMode === "dark" ? "light" : "dark";
    await this.setThemeMode(nextMode);
  }

  /** 動き軽減設定（`auto | on | off`）を更新し永続化する */
  async setReducedMotion(setting: ReducedMotionSetting): Promise<void> {
    this.reducedMotion = setting;
    this.syncLightweightCache();
    this.applyReducedMotionToDom();
    await this.persist();
  }

  /**
   * カスタム CSS をサニタイズした上で適用・永続化する
   */
  async setCustomCss(rawCss: string): Promise<CssSanitizeResult> {
    const sanitized = sanitizeCustomCss(rawCss);
    this.customCss = sanitized.css;
    this.applyCustomCssToDom();
    await this.persist();
    return sanitized;
  }

  /**
   * カスタムページ一覧の変更をメニューレイアウトへ自動同期する
   */
  async syncMenuWithCustomPages(
    customPages: readonly CustomPage[],
    persistIfChanged: boolean = true,
  ): Promise<void> {
    const snapshotPages = customPages.map((p) => ({
      ...$state.snapshot(p),
      widgets: p.widgets.map((w) => ({ ...$state.snapshot(w) })),
    }));
    this.syncedCustomPages = snapshotPages;
    const prevJson = JSON.stringify($state.snapshot(this.menuLayout));
    const nextLayout = validateAndNormalizeMenuLayout(
      $state.snapshot(this.menuLayout),
      snapshotPages,
    );
    this.menuLayout = nextLayout;
    if (persistIfChanged && prevJson !== JSON.stringify(nextLayout)) {
      await this.persist();
    }
  }

  /** 下タブバー・左ドロワー・右ドロワーの有効/無効を切り替える（最低1系統ON・設定締め出し防止） */
  async setMenuSystemEnabled(
    system: "tabBar" | "leftDrawer" | "rightDrawer",
    enabled: boolean,
  ): Promise<void> {
    if (this.isMenuEditingLocked) {
      throw new Error("メニュー設定は暗証番号で保護されています。");
    }
    const current = $state.snapshot(this.menuLayout);
    const candidate: MenuLayoutConfig = {
      ...current,
      enableTabBar: system === "tabBar" ? enabled : current.enableTabBar,
      enableLeftDrawer:
        system === "leftDrawer" ? enabled : current.enableLeftDrawer,
      enableRightDrawer:
        system === "rightDrawer" ? enabled : current.enableRightDrawer,
    };
    if (
      !candidate.enableTabBar &&
      !candidate.enableLeftDrawer &&
      !candidate.enableRightDrawer
    ) {
      throw new Error(
        "下タブバー・左ドロワー・右ドロワーのうち、最低 1 系統は有効にしておく必要があります。",
      );
    }
    this.menuLayout = validateAndNormalizeMenuLayout(
      candidate,
      this.syncedCustomPages,
    );
    await this.persist();
  }

  /** メニューレイアウト項目の表示設定を更新する */
  async updateMenuItem(
    itemId: string,
    patch: Partial<
      Pick<
        MenuLayoutItem,
        "label" | "showInTabBar" | "showInLeftDrawer" | "showInRightDrawer"
      >
    >,
  ): Promise<void> {
    if (this.isMenuEditingLocked) {
      throw new Error("メニュー設定は暗証番号で保護されています。");
    }
    const current = $state.snapshot(this.menuLayout);
    const nextItems = current.items.map((item) =>
      item.id === itemId ? { ...item, ...patch } : item,
    );
    this.menuLayout = validateAndNormalizeMenuLayout(
      {
        ...current,
        items: nextItems,
      },
      this.syncedCustomPages,
    );
    await this.persist();
  }

  /** メニュー項目の並び順を上下へ移動する */
  async moveMenuItem(itemId: string, direction: "up" | "down"): Promise<void> {
    if (this.isMenuEditingLocked) {
      throw new Error("メニュー設定は暗証番号で保護されています。");
    }
    const current = $state.snapshot(this.menuLayout);
    const items = [...current.items].sort((a, b) => a.sortOrder - b.sortOrder);
    const idx = items.findIndex((item) => item.id === itemId);
    if (idx < 0) {
      return;
    }
    const targetIdx = direction === "up" ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= items.length) {
      return;
    }
    const [moved] = items.splice(idx, 1);
    items.splice(targetIdx, 0, moved);
    this.menuLayout = validateAndNormalizeMenuLayout(
      {
        ...current,
        items: items.map((item, sortOrder) => ({ ...item, sortOrder })),
      },
      this.syncedCustomPages,
    );
    await this.persist();
  }

  /** メニューレイアウト設定を初期値へ戻す */
  async resetMenuLayout(): Promise<void> {
    if (this.isMenuEditingLocked) {
      throw new Error("メニュー設定は暗証番号で保護されています。");
    }
    this.menuLayout = createDefaultMenuLayoutConfig(this.syncedCustomPages);
    await this.persist();
  }

  /** メニュー設定編集の PIN ロック要否を切り替える */
  async setMenuEditPinLock(enabled: boolean): Promise<void> {
    if (enabled && !this.hasPinConfigured) {
      throw new Error("先に暗証番号（PIN）を設定してください。");
    }
    if (!enabled && this.isMenuEditingLocked) {
      throw new Error("メニュー設定ロックを解除してから変更してください。");
    }
    this.menuLayout = {
      ...$state.snapshot(this.menuLayout),
      lockMenuEditingWithPin: enabled,
    };
    if (!enabled) {
      this.isMenuEditUnlocked = false;
    }
    await this.persist();
  }

  /**
   * 暗証番号（PIN）を新規設定する
   */
  async setupPin(newPin: string): Promise<void> {
    if (this.hasPinConfigured) {
      throw new Error(
        "すでに暗証番号が設定されています。変更機能を使用してください。",
      );
    }
    const record = await createPinRecord(newPin);
    this.pinHash = record.pinHash;
    this.pinSalt = record.pinSalt;
    this.pinIterations = record.pinIterations;
    this.isLocked = false;
    this.isMenuEditUnlocked = true;
    await this.persist();
    this.syncLightweightCache();
  }

  /**
   * 現在の PIN を検証した上で新しい PIN へ変更する
   */
  async changePin(currentPin: string, newPin: string): Promise<boolean> {
    const valid = await this.verifyCurrentPin(currentPin);
    if (!valid) {
      return false;
    }
    const record = await createPinRecord(newPin);
    this.pinHash = record.pinHash;
    this.pinSalt = record.pinSalt;
    this.pinIterations = record.pinIterations;
    await this.persist();
    this.syncLightweightCache();
    return true;
  }

  /**
   * 現在の PIN を検証した上で PIN ロック設定を解除（削除）する
   */
  async disablePin(currentPin: string): Promise<boolean> {
    const valid = await this.verifyCurrentPin(currentPin);
    if (!valid) {
      return false;
    }
    this.pinHash = undefined;
    this.pinSalt = undefined;
    this.pinIterations = undefined;
    this.isLocked = false;
    this.isMenuEditUnlocked = false;
    this.pinLockout = createEmptyPinLockoutState();
    this.syncLockoutCache();
    this.menuLayout = {
      ...$state.snapshot(this.menuLayout),
      lockMenuEditingWithPin: false,
    };
    await this.persist();
    this.syncLightweightCache();
    return true;
  }

  /** 起動画面ロックを手動で即時有効化する */
  lockNow(): void {
    if (this.hasPinConfigured) {
      this.isLocked = true;
      this.isMenuEditUnlocked = false;
    }
  }

  /** 入力された PIN で画面全体のロックを解除する */
  async unlockApp(pin: string): Promise<boolean> {
    const valid = await this.verifyCurrentPin(pin);
    if (valid) {
      this.isLocked = false;
    }
    return valid;
  }

  /** 入力された PIN でメニュー設定編集のロックを一時解除する */
  async unlockMenuEditing(pin: string): Promise<boolean> {
    const valid = await this.verifyCurrentPin(pin);
    if (valid) {
      this.isMenuEditUnlocked = true;
    }
    return valid;
  }

  /** メニュー設定編集を再ロックする */
  lockMenuEditing(): void {
    this.isMenuEditUnlocked = false;
  }

  /** 現在の PIN ロックアウト残り待機秒数を返す（未ロックアウト時は `0`） */
  getPinLockoutRemainingSeconds(nowMs: number = this.nowProvider()): number {
    return getPinLockoutRemainingSeconds(this.pinLockout, nowMs);
  }

  /** 現在 PIN 試行がクールダウンロックアウト中かを返す */
  isPinLockedOut(nowMs: number = this.nowProvider()): boolean {
    return this.getPinLockoutRemainingSeconds(nowMs) > 0;
  }

  /**
   * バックアップ復元などの機密操作前に現在の PIN を検証する
   */
  async verifyPinForSensitiveAction(
    pin: string,
  ): Promise<PinVerificationActionResult> {
    if (!this.hasPinConfigured) {
      return { ok: true, lockoutRemainingSeconds: 0 };
    }

    const beforeRemaining = this.getPinLockoutRemainingSeconds();
    if (beforeRemaining > 0) {
      return {
        ok: false,
        lockoutRemainingSeconds: beforeRemaining,
        error: `試行回数上限のためロック中です。${beforeRemaining} 秒後に再試行してください。`,
      };
    }

    if (typeof pin !== "string" || pin.length === 0) {
      return {
        ok: false,
        lockoutRemainingSeconds: 0,
        error: "現在の暗証番号（PIN）を入力してください。",
      };
    }

    const valid = await this.verifyCurrentPin(pin);
    if (valid) {
      return { ok: true, lockoutRemainingSeconds: 0 };
    }

    const afterRemaining = this.getPinLockoutRemainingSeconds();
    if (afterRemaining > 0) {
      return {
        ok: false,
        lockoutRemainingSeconds: afterRemaining,
        error: `暗証番号の連続失敗により一時ロックされました。${afterRemaining} 秒後に再試行してください。`,
      };
    }

    return {
      ok: false,
      lockoutRemainingSeconds: 0,
      error: "現在の暗証番号が一致しません。",
    };
  }

  private async verifyCurrentPin(pin: string): Promise<boolean> {
    if (!this.hasPinConfigured) {
      return false;
    }
    const nowMs = this.nowProvider();
    if (getPinLockoutRemainingSeconds(this.pinLockout, nowMs) > 0) {
      return false;
    }
    const valid = await verifyPin(pin, {
      pinHash: this.pinHash,
      pinSalt: this.pinSalt,
      pinIterations: this.pinIterations,
    });
    if (valid) {
      this.pinLockout = createEmptyPinLockoutState();
    } else {
      this.pinLockout = recordPinFailure(this.pinLockout, nowMs);
    }
    this.syncLockoutCache();
    return valid;
  }

  private syncLockoutCache(): void {
    writeSafeStorage(
      CACHE_KEY_PIN_LOCKOUT,
      serializePinLockoutState(this.pinLockout),
      this.storageOverride,
    );
  }

  private bindMediaListeners(): void {
    if (
      this.listenersBound ||
      typeof window === "undefined" ||
      !window.matchMedia
    ) {
      return;
    }
    this.listenersBound = true;

    const colorSchemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
    this.systemPrefersDark = colorSchemeQuery.matches;
    colorSchemeQuery.addEventListener("change", (event) => {
      this.systemPrefersDark = event.matches;
      if (this.themeMode === "auto") {
        void this.applyThemeToDom();
      }
    });

    const reducedMotionQuery = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    );
    this.systemPrefersReducedMotion = reducedMotionQuery.matches;
    reducedMotionQuery.addEventListener("change", (event) => {
      this.systemPrefersReducedMotion = event.matches;
      if (this.reducedMotion === "auto") {
        this.applyReducedMotionToDom();
      }
    });
  }

  private async applyThemeToDom(): Promise<void> {
    if (typeof document === "undefined" || typeof ui !== "function") {
      return;
    }
    ui("mode", this.resolvedThemeMode);
    await ui("theme", this.themeColor);
    this.updateMetaThemeColor();
  }

  private applyReducedMotionToDom(): void {
    if (typeof document === "undefined") {
      return;
    }
    document.documentElement.dataset.reducedMotion = this.resolvedReducedMotion
      ? "on"
      : "off";
  }

  private applyCustomCssToDom(): void {
    if (typeof document === "undefined") {
      return;
    }
    let styleEl = document.getElementById(
      CUSTOM_CSS_STYLE_ELEMENT_ID,
    ) as HTMLStyleElement | null;
    if (!this.customCss) {
      styleEl?.remove();
      return;
    }
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = CUSTOM_CSS_STYLE_ELEMENT_ID;
      document.head.appendChild(styleEl);
    }
    // innerHTML は使わず textContent で安全に CSS のみを注入する
    styleEl.textContent = this.customCss;
  }

  private updateMetaThemeColor(): void {
    if (typeof document === "undefined") {
      return;
    }
    const meta = document.querySelector("meta[name=theme-color]");
    if (!meta) {
      return;
    }
    const surfaceContainer = getComputedStyle(document.body)
      .getPropertyValue("--surface-container")
      .trim();
    if (surfaceContainer) {
      meta.setAttribute("content", surfaceContainer);
    }
  }

  private syncLightweightCache(): void {
    writeSafeStorage(
      CACHE_KEY_THEME_COLOR,
      this.themeColor,
      this.storageOverride,
    );
    writeSafeStorage(
      CACHE_KEY_THEME_MODE,
      this.themeMode,
      this.storageOverride,
    );
    writeSafeStorage(
      CACHE_KEY_REDUCED_MOTION,
      this.reducedMotion,
      this.storageOverride,
    );
    writeSafeStorage(
      CACHE_KEY_PIN_ENABLED,
      hasPinCredentials(this) ? "1" : "0",
      this.storageOverride,
    );
  }

  private async persist(): Promise<void> {
    const payload: AppSettings = {
      id: DEFAULT_SETTINGS_ID,
      themeColor: this.themeColor,
      themeMode: this.themeMode,
      reducedMotion: this.reducedMotion,
      customCss: this.customCss,
      pinHash: this.pinHash,
      pinSalt: this.pinSalt,
      pinIterations: this.pinIterations,
      menuLayout: structuredClone(
        validateAndNormalizeMenuLayout(
          $state.snapshot(this.menuLayout),
          this.syncedCustomPages,
        ),
      ),
      updatedAt: new Date().toISOString(),
    };
    await this.persistence.putAppSettings(payload);
  }
}

/** アプリ全体で共有する設定状態インスタンス */
export const settingsState = new SettingsState();
