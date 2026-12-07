/**
 * MoneyKeeper インポーター共通契約および将来連携アダプター予約型定義
 *
 * 手動・CSV・ローカルメール解析・公開 API (OAuth)・FeliCa (ICOCA)・Mobiry Days 等
 * すべての取り込み手段が共通の `RawEvent` を出力する疎結合なアダプター契約を定義する。
 */

import type { RawEvent, RawEventSource } from "../types";

/** 取り込み時に安全破棄されたデータの記録 */
export interface ImporterDiscardItem {
  /** 破棄理由 */
  reason: string;
  /** 件名または行番号などの識別ラベル */
  label?: string;
  /** 抜粋テキスト（機密でない範囲の判定補助用） */
  snippet?: string;
}

/** すべてのインポーターが返す統一結果 */
export interface ImporterResult {
  /** 生ログソース種別 */
  source: RawEventSource;
  /** アダプター識別子 */
  adapterId: string;
  /** 生成された生ログイベント一覧 */
  events: RawEvent[];
  /** 安全破棄されたエントリ一覧 */
  discarded: ImporterDiscardItem[];
  /** パース上の警告メッセージ */
  warnings: string[];
}

/** インポーター共通アダプター契約 */
export interface ImporterAdapter<
  TInput = unknown,
  TOptions = Record<string, unknown>,
> {
  /** 一意なアダプター ID */
  readonly id: string;
  /** UI 表示名 */
  readonly name: string;
  /** 出力する `RawEventSource` 種別 */
  readonly source: RawEventSource;
  /** アダプターの説明 */
  readonly description: string;
  /** 入力データを解析して `RawEvent` 群を出力する */
  parse(
    input: TInput,
    options?: TOptions,
  ): Promise<ImporterResult> | ImporterResult;
}

// =============================================================================
// 将来連携用予約型（Phase 5 以降の FeliCa / Mobiry Days / 公開 OAuth API 用）
// =============================================================================

/** 対応予定の交通系 IC (FeliCa) カード種別 */
export type FelicaCardType =
  | "icoca"
  | "suica"
  | "pasmo"
  | "pitapa"
  | "nimoca"
  | "hayakaken"
  | "kitaca"
  | "manaca"
  | "sugoca"
  | "toica"
  | "other";

/** ICOCA / 交通系 IC カード履歴生レコード（予約型） */
export interface IcocaHistoryRecord {
  /** カード内連番 */
  sequenceId: number;
  /** 処理種別（物販 / 乗車 / チャージ / 窓口等） */
  processType: "fare" | "shopping" | "charge" | "refund" | "other";
  /** 機器種別コード */
  machineTypeCode: number;
  /** 利用日（`YYYY-MM-DD`） */
  occurredDate: string;
  /** 入場駅・利用元名（任意） */
  entryStation?: string;
  /** 出場駅・加盟店名（任意） */
  exitStation?: string;
  /** 取引後残高（円） */
  balanceAfter: number;
  /** 前回履歴との増減額（円・マイナスが利用、プラスがチャージ） */
  amountDelta: number;
  /** カード IDm ハッシュ（端末識別用・生 IDm 非保存） */
  cardKeyHash: string;
}

/** ICOCA インポーターアダプター予約契約 */
export interface IcocaAdapterContract extends ImporterAdapter<
  readonly IcocaHistoryRecord[],
  { accountId?: string; cardType?: FelicaCardType }
> {
  readonly source: "felica";
}

/** Mobiry Days 乗車履歴レコード（予約型） */
export interface MobiryDaysTripRecord {
  tripId: string;
  occurredDate: string;
  routeName: string;
  boardingStop: string;
  alightingStop: string;
  fareAmount: number;
  balanceAfter?: number;
}

/** Mobiry Days チャージ履歴レコード（予約型） */
export interface MobiryDaysChargeRecord {
  chargeId: string;
  occurredDate: string;
  amount: number;
  paymentMethodLabel: string;
}

/** Mobiry Days インポーターアダプター予約契約 */
export interface MobiryDaysAdapterContract extends ImporterAdapter<
  {
    trips: readonly MobiryDaysTripRecord[];
    charges: readonly MobiryDaysChargeRecord[];
  },
  { accountId?: string }
> {
  readonly source: "mobiry";
}

/** 公開 API (OAuth) 連携対象プロバイダー識別子（予約型） */
export type OAuthProviderId = "octopus_energy_jp" | "generic_oauth2";

/** OAuth トークンのメタデータ（アクセストークン平文は永続化対象外） */
export interface OAuthTokenMetadata {
  providerId: OAuthProviderId;
  accountId: string;
  scopes: readonly string[];
  expiresAt?: string;
  lastSyncedAt?: string;
}

/** 公開 OAuth API インポーターアダプター予約契約 */
export interface OAuthImporterContract<
  TPayload = unknown,
> extends ImporterAdapter<TPayload, { metadata: OAuthTokenMetadata }> {
  readonly source: "api";
  readonly providerId: OAuthProviderId;
}
