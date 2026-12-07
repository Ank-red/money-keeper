/**
 * アプリ設定状態管理（Svelte 5 Runes）
 *
 * テーマカラー・テーマモード（`auto | light | dark`）・動きの軽減（`auto | on | off`）・
 * ダッシュボード並び順を Dexie に永続化し、OS のメディアクエリ変更にも連動させる。
 */

import { createDefaultAppSettings, db, initializeDatabase } from "../core/db";
import {
  type AppSettings,
  DEFAULT_DASHBOARD_ORDER,
  DEFAULT_SETTINGS_ID,
  DEFAULT_THEME_COLOR,
  type ReducedMotionSetting,
  type ThemeModeSetting,
} from "../core/types";

/** テーマモード初期描画ちらつき防止用の軽量キャッシュキー */
const CACHE_KEY_THEME_COLOR = "mk:theme-color";
const CACHE_KEY_THEME_MODE = "mk:theme-mode";
const CACHE_KEY_REDUCED_MOTION = "mk:reduced-motion";

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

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

function readSafeStorage(key: string): string | null {
  try {
    return typeof localStorage !== "undefined"
      ? localStorage.getItem(key)
      : null;
  } catch {
    return null;
  }
}

function writeSafeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
    }
  } catch {
    // ストレージ制限環境ではキャッシュ書き込みを無視する
  }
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

/** テーマ・アクセシビリティ・ダッシュボード設定のリアクティブ状態クラス */
class SettingsState {
  themeColor = $state<string>(DEFAULT_THEME_COLOR);
  themeMode = $state<ThemeModeSetting>("auto");
  reducedMotion = $state<ReducedMotionSetting>("auto");
  dashboardOrder = $state<string[]>([...DEFAULT_DASHBOARD_ORDER]);
  systemPrefersDark = $state<boolean>(getSystemDarkPreference());
  systemPrefersReducedMotion = $state<boolean>(
    getSystemReducedMotionPreference(),
  );
  initialized = $state<boolean>(false);

  private listenersBound = false;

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

  constructor() {
    const cachedColor = readSafeStorage(CACHE_KEY_THEME_COLOR);
    if (cachedColor && HEX_COLOR_PATTERN.test(cachedColor)) {
      this.themeColor = cachedColor;
    }
    this.themeMode = parseThemeMode(readSafeStorage(CACHE_KEY_THEME_MODE));
    this.reducedMotion = parseReducedMotion(
      readSafeStorage(CACHE_KEY_REDUCED_MOTION),
    );
  }

  /**
   * Dexie から設定を読み込み、DOM（BeerCSS / meta theme-color / reduced-motion）および
   * OS メディアクエリ監視を初期化する
   */
  async init(): Promise<void> {
    this.bindMediaListeners();
    this.applyReducedMotionToDom();
    await this.applyThemeToDom();

    await initializeDatabase();
    const stored =
      (await db.appSettings.get(DEFAULT_SETTINGS_ID)) ??
      createDefaultAppSettings();

    this.themeColor = HEX_COLOR_PATTERN.test(stored.themeColor)
      ? stored.themeColor
      : DEFAULT_THEME_COLOR;
    this.themeMode = stored.themeMode;
    this.reducedMotion = stored.reducedMotion;
    this.dashboardOrder =
      stored.dashboardOrder.length > 0
        ? [...stored.dashboardOrder]
        : [...DEFAULT_DASHBOARD_ORDER];
    this.initialized = true;

    this.syncLightweightCache();
    this.applyReducedMotionToDom();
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

  /** ダッシュボードカードの並び順を更新し永続化する */
  async setDashboardOrder(orderedIds: readonly string[]): Promise<void> {
    this.dashboardOrder = [...orderedIds];
    await this.persist();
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
    writeSafeStorage(CACHE_KEY_THEME_COLOR, this.themeColor);
    writeSafeStorage(CACHE_KEY_THEME_MODE, this.themeMode);
    writeSafeStorage(CACHE_KEY_REDUCED_MOTION, this.reducedMotion);
  }

  private async persist(): Promise<void> {
    const payload: AppSettings = {
      id: DEFAULT_SETTINGS_ID,
      themeColor: this.themeColor,
      themeMode: this.themeMode,
      reducedMotion: this.reducedMotion,
      dashboardOrder: [...$state.snapshot(this.dashboardOrder)],
      updatedAt: new Date().toISOString(),
    };
    await db.appSettings.put(payload);
  }
}

/** アプリ全体で共有する設定状態インスタンス */
export const settingsState = new SettingsState();
