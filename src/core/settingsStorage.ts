/**
 * アプリ設定の軽量ストレージキャッシュ・永続化アダプター契約・OS 環境判定モジュール
 */

import { db, initializeDatabase } from "./db.ts";
import { isValidPinIterations } from "./pinLock.ts";
import type {
  AppSettings,
  CustomPage,
  ReducedMotionSetting,
  ThemeModeSetting,
} from "./types.ts";
import { DEFAULT_SETTINGS_ID } from "./types.ts";

/** テーマカラー初期描画ちらつき防止用の軽量キャッシュキー */
export const CACHE_KEY_THEME_COLOR = "mk:theme-color";
/** テーマモード初期描画ちらつき防止用の軽量キャッシュキー */
export const CACHE_KEY_THEME_MODE = "mk:theme-mode";
/** 動き軽減設定の軽量キャッシュキー */
export const CACHE_KEY_REDUCED_MOTION = "mk:reduced-motion";
/** PIN ロック有効時の起動直後チラつき防止用の軽量真偽値フラグキャッシュキー */
export const CACHE_KEY_PIN_ENABLED = "mk:pin-enabled";
/** カスタム CSS 注入用 `<style>` 要素の固定 ID */
export const CUSTOM_CSS_STYLE_ELEMENT_ID = "mk-custom-css";

/** 6 桁 HEX カラー文字列の検証パターン */
export const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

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

/** Dexie 標準データベースを使用する既定の設定永続化アダプター */
export const DEFAULT_PERSISTENCE: SettingsPersistenceAdapter = {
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

/** 例外を投げずにストレージから指定キーの文字列値を安全に読み取る */
export function readSafeStorage(
  key: string,
  override?: SettingsStorageLike | null,
): string | null {
  try {
    return resolveStorage(override)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** 例外を投げずにストレージへ指定キーの文字列値を安全に書き込む */
export function writeSafeStorage(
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

/** 設定オブジェクトに有効な PIN 認証情報（ハッシュ・ソルト・反復回数）が揃っているか判定する */
export function hasPinCredentials(state: {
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

/** ストレージ文字列をテーマモード設定値へ安全に変換する（不正時は `"auto"`） */
export function parseThemeMode(raw: string | null): ThemeModeSetting {
  if (raw === "light" || raw === "dark" || raw === "auto") {
    return raw;
  }
  return "auto";
}

/** ストレージ文字列を動き軽減設定値へ安全に変換する（不正時は `"auto"`） */
export function parseReducedMotion(raw: string | null): ReducedMotionSetting {
  if (raw === "on" || raw === "off" || raw === "auto") {
    return raw;
  }
  return "auto";
}

/** OS / ブラウザのカラースキーム設定がダークモードかどうかを取得する */
export function getSystemDarkPreference(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) {
    return false;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** OS / ブラウザの視差効果・動き軽減設定（prefers-reduced-motion）が有効かどうかを取得する */
export function getSystemReducedMotionPreference(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
