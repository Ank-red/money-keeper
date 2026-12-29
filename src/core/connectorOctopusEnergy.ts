/**
 * オクトパスエナジー（Kraken GraphQL API）コネクター
 *
 * 端末ローカルに保持した認証情報を用いて Cloudflare Pages Function の
 * ゼロ知識プロキシ（`/api/proxy/octopus`）経由で電力使用量（30分値・日次集計）と 請求データを取得し、推移確認データと
 * `RawEvent[]` へ変換する。 オフライン・ローカル検証向けに JSON ファイル読み込みフォールバックも提供する。
 */

import type { ConnectorResult, DataConnector } from "./connectorContract.ts";
import type { ImporterDiscardItem } from "./importerTypes.ts";
import type { RawEvent } from "./types.ts";

/** 既定のゼロ知識 CORS プロキシパス */
const DEFAULT_OCTOPUS_PROXY_ENDPOINT = "/api/proxy/octopus";

/** 30分値電力使用量レコード */
export interface OctopusHalfHourlyReading {
  /** 開始日時（ISO 8601） */
  startAt: string;
  /** 終了日時（ISO 8601） */
  endAt: string;
  /** 使用電力量（kWh） */
  kwh: number;
  /** 概算または実績電気代（円・任意） */
  costYen?: number;
}

/** 日次電力使用量サマリ */
export interface OctopusDailyUsage {
  /** 日付（`YYYY-MM-DD`） */
  date: string;
  /** 当日合計使用量（kWh） */
  totalKwh: number;
  /** 30分値レコード数 */
  readingCount: number;
  /** 概算または実績電気代（円） */
  estimatedYen: number;
}

/** 請求・決済レコード */
export interface OctopusBillRecord {
  /** 請求 ID */
  id: string;
  /** 請求日または対象終了日（`YYYY-MM-DD`） */
  issuedDate: string;
  /** 対象期間開始日（任意） */
  fromDate?: string;
  /** 対象期間終了日（任意） */
  toDate?: string;
  /** 請求金額（円・正数） */
  amountYen: number;
  /** 摘要ラベル */
  description?: string;
}

/** オクトパスエナジー解析済みデータセット */
export interface OctopusEnergyDataset {
  accountNumber: string;
  halfHourlyReadings: OctopusHalfHourlyReading[];
  dailyUsages: OctopusDailyUsage[];
  bills: OctopusBillRecord[];
  /** 部分取得時の警告メッセージ（請求クエリ非対応・権限外など） */
  warnings?: string[];
}

/** 認証・API 取得パラメータ */
export interface OctopusApiCredentials {
  email?: string;
  password?: string;
  apiKey?: string;
  accountNumber: string;
  /** 日次概算時の 1 kWh あたり単価（円・既定 31 円） */
  unitPriceYenPerKwh?: number;
  /** プロキシエンドポイント（既定 `/api/proxy/octopus`） */
  proxyEndpoint?: string;
}

/** コネクター変換オプション */
export interface OctopusConnectorOptions {
  accountId?: string;
  /** 請求データがない場合または日次概算モード時に日次概算を `RawEvent` 化するか */
  includeDailyEstimates?: boolean;
  /** 1 kWh あたり単価（円・既定 31） */
  unitPriceYenPerKwh?: number;
  now?: string;
}

const LOCAL_CONFIG_STORAGE_KEY = "mk:octopus-local-config-v1";

/** 端末ローカル設定の保存用型（パスワード平文は明示的に許可された場合のみ保持） */
export interface OctopusSavedLocalConfig {
  accountNumber: string;
  email?: string;
  unitPriceYenPerKwh: number;
}

/** 端末ローカルにアカウント番号・メール・単価設定を保存する */
export function saveOctopusLocalConfig(config: OctopusSavedLocalConfig): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.setItem(LOCAL_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // ストレージ制限環境では無視
  }
}

/** 端末ローカルから設定を読み込む */
export function loadOctopusLocalConfig(): OctopusSavedLocalConfig | null {
  if (typeof localStorage === "undefined") {
    return null;
  }
  try {
    const raw = localStorage.getItem(LOCAL_CONFIG_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<OctopusSavedLocalConfig>;
    if (typeof parsed.accountNumber !== "string") {
      return null;
    }
    return {
      accountNumber: parsed.accountNumber,
      email: typeof parsed.email === "string" ? parsed.email : "",
      unitPriceYenPerKwh:
        typeof parsed.unitPriceYenPerKwh === "number" &&
        Number.isFinite(parsed.unitPriceYenPerKwh) &&
        parsed.unitPriceYenPerKwh > 0
          ? parsed.unitPriceYenPerKwh
          : 31,
    };
  } catch {
    return null;
  }
}

/** 30分値レコードを日次（`YYYY-MM-DD`）へ集計する */
export function aggregateHalfHourlyToDaily(
  readings: readonly OctopusHalfHourlyReading[],
  unitPriceYenPerKwh: number = 31,
): OctopusDailyUsage[] {
  const byDate = new Map<
    string,
    {
      totalKwh: number;
      readingCount: number;
      costSum: number;
      hasCost: boolean;
    }
  >();

  for (const r of readings) {
    const date = r.startAt.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      continue;
    }
    const current = byDate.get(date) ?? {
      totalKwh: 0,
      readingCount: 0,
      costSum: 0,
      hasCost: false,
    };
    current.totalKwh += r.kwh;
    current.readingCount += 1;
    if (typeof r.costYen === "number" && Number.isFinite(r.costYen)) {
      current.costSum += r.costYen;
      current.hasCost = true;
    }
    byDate.set(date, current);
  }

  return Array.from(byDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, agg]) => ({
      date,
      totalKwh: Math.round(agg.totalKwh * 100) / 100,
      readingCount: agg.readingCount,
      estimatedYen: agg.hasCost
        ? Math.round(agg.costSum)
        : Math.round(agg.totalKwh * unitPriceYenPerKwh),
    }));
}

interface GraphQlResponse<TData> {
  data?: TData;
  errors?: Array<{ message?: string }>;
  error?: string;
}

/** Kraken GraphQL API 向け Authorization ヘッダー値を整形する（二重付与防止） */
export function formatOctopusAuthHeader(token: string): string {
  const trimmed = token.trim();
  return trimmed.startsWith("JWT ") ? trimmed : `JWT ${trimmed}`;
}

function toScalarString(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return fallback;
}

function throwOctopusHttpFailure(params: {
  status: number;
  endpoint: string;
  contentType: string;
  rawText: string;
  jsonError?: string;
}): never {
  const { status, endpoint, contentType, rawText, jsonError } = params;
  if (jsonError) {
    throw new Error(
      `オクトパスエナジー API 通信エラー（HTTP ${status}）: ${jsonError}`,
    );
  }
  const trimmedStart = rawText.trimStart();
  if (
    contentType.toLowerCase().includes("text/html") ||
    trimmedStart.startsWith("<!") ||
    trimmedStart.startsWith("<html")
  ) {
    throw new Error(
      `プロキシエンドポイント（${endpoint}）が JSON ではなく HTML を返しました（HTTP ${status}）。ローカルプレビュー環境など Cloudflare Pages Function が動作していない環境では API 連携を利用できません。`,
    );
  }
  throw new Error(`オクトパスエナジー API 通信エラー（HTTP ${status}）`);
}

async function postOctopusGraphQl<TData>(
  endpoint: string,
  query: string,
  variables: Record<string, unknown>,
  options: { token?: string; fetcher?: typeof fetch } = {},
): Promise<TData> {
  const fetcher = options.fetcher ?? fetch;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (options.token) {
    headers["Authorization"] = formatOctopusAuthHeader(options.token);
  }

  let response: Response;
  try {
    response = await fetcher(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ query, variables }),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `オクトパスエナジー API へのネットワーク接続に失敗しました（${detail}）。`,
    );
  }

  const contentType = response.headers.get("Content-Type") ?? "";
  const rawText = await response.text();
  let json: GraphQlResponse<TData> | null = null;
  if (rawText.trim().length > 0) {
    try {
      json = JSON.parse(rawText) as GraphQlResponse<TData>;
    } catch {
      json = null;
    }
  }

  if (!response.ok) {
    throwOctopusHttpFailure({
      status: response.status,
      endpoint,
      contentType,
      rawText,
      jsonError: json?.error,
    });
  }

  if (!json || typeof json !== "object") {
    throw new Error(
      `プロキシエンドポイント（${endpoint}）から JSON 以外の応答が返されました。Cloudflare Pages 環境でアクセスしているか確認してください。`,
    );
  }

  if (Array.isArray(json.errors) && json.errors.length > 0) {
    const firstMsg =
      json.errors[0]?.message ?? "GraphQL エラーが発生しました。";
    throw new Error(`オクトパスエナジー API エラー: ${firstMsg}`);
  }
  if (!json.data) {
    throw new Error(
      "オクトパスエナジー API から有効なデータが返されませんでした。",
    );
  }
  return json.data;
}

const OBTAIN_TOKEN_MUTATION = `
  mutation ObtainKrakenToken($input: ObtainJSONWebTokenInput!) {
    obtainKrakenToken(input: $input) {
      token
    }
  }
`;

const FETCH_USAGE_QUERY = `
  query FetchOctopusUsage($accountNumber: String!, $fromDatetime: DateTime, $toDatetime: DateTime) {
    account(accountNumber: $accountNumber) {
      number
      properties {
        electricitySupplyPoints {
          halfHourlyReadings(fromDatetime: $fromDatetime, toDatetime: $toDatetime) {
            startAt
            endAt
            value
          }
        }
      }
    }
  }
`;

const FETCH_BILLS_QUERY = `
  query FetchOctopusBills($accountNumber: String!) {
    account(accountNumber: $accountNumber) {
      bills(first: 12) {
        edges {
          node {
            id
            issuedDate
            fromDate
            toDate
            totalCharges {
              grossTotal
            }
          }
        }
      }
    }
  }
`;

interface RawKrakenAccountPayload {
  account?: {
    number?: string;
    bills?: {
      edges?: Array<{
        node?: {
          id?: string;
          issuedDate?: string;
          fromDate?: string;
          toDate?: string;
          totalCharges?: { grossTotal?: number | string };
        };
      }>;
    };
    properties?: Array<{
      electricitySupplyPoints?: Array<{
        halfHourlyReadings?: Array<{
          startAt?: string;
          endAt?: string;
          value?: number | string;
          costEstimate?: number | string;
        }>;
      }>;
    }>;
  };
}

/** ゼロ知識プロキシ経由でオクトパスエナジー API から電力使用量と請求データを取得する */
export async function fetchOctopusEnergyDataset(
  credentials: OctopusApiCredentials,
  fetcher: typeof fetch = fetch,
): Promise<OctopusEnergyDataset> {
  const endpoint = credentials.proxyEndpoint || DEFAULT_OCTOPUS_PROXY_ENDPOINT;
  const accountNumber = credentials.accountNumber.trim();
  if (!accountNumber) {
    throw new Error("アカウント番号（例: A-XXXXXXXX）を入力してください。");
  }

  const tokenInput: Record<string, string> = {};
  if (credentials.apiKey?.trim()) {
    tokenInput["APIKey"] = credentials.apiKey.trim();
  } else if (credentials.email?.trim() && credentials.password) {
    tokenInput["email"] = credentials.email.trim();
    tokenInput["password"] = credentials.password;
  } else {
    throw new Error(
      "API キー、またはメールアドレスとパスワードを入力してください。",
    );
  }

  const authData = await postOctopusGraphQl<{
    obtainKrakenToken?: { token?: string };
  }>(endpoint, OBTAIN_TOKEN_MUTATION, { input: tokenInput }, { fetcher });

  const token = authData.obtainKrakenToken?.token;
  if (!token) {
    throw new Error(
      "認証トークンの取得に失敗しました。認証情報を確認してください。",
    );
  }

  const nowDate = new Date();
  const fromDate = new Date(nowDate.getTime() - 30 * 24 * 60 * 60 * 1000);
  const usageData = await postOctopusGraphQl<RawKrakenAccountPayload>(
    endpoint,
    FETCH_USAGE_QUERY,
    {
      accountNumber,
      fromDatetime: fromDate.toISOString(),
      toDatetime: nowDate.toISOString(),
    },
    { token, fetcher },
  );

  // 請求クエリは別リクエストで実行し、失敗しても電力使用量取得は継続する
  const warnings: string[] = [];
  let billsData: RawKrakenAccountPayload | null = null;
  try {
    billsData = await postOctopusGraphQl<RawKrakenAccountPayload>(
      endpoint,
      FETCH_BILLS_QUERY,
      { accountNumber },
      { token, fetcher },
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    warnings.push(
      `請求データの取得をスキップしました（電力使用量のみ表示しています）: ${detail}`,
    );
  }

  const mergedPayload: RawKrakenAccountPayload = {
    account: {
      ...usageData.account,
      bills: billsData?.account?.bills ?? usageData.account?.bills,
    },
  };

  const dataset = normalizeKrakenAccountPayload(
    mergedPayload,
    accountNumber,
    credentials.unitPriceYenPerKwh ?? 31,
  );
  if (warnings.length > 0) {
    dataset.warnings = warnings;
  }
  return dataset;
}

function extractKrakenHalfHourlyReadings(
  account: RawKrakenAccountPayload["account"],
): OctopusHalfHourlyReading[] {
  const halfHourlyReadings: OctopusHalfHourlyReading[] = [];
  for (const prop of account?.properties ?? []) {
    for (const point of prop.electricitySupplyPoints ?? []) {
      for (const reading of point.halfHourlyReadings ?? []) {
        const kwh = Number(reading.value);
        if (!reading.startAt || !Number.isFinite(kwh) || kwh < 0) {
          continue;
        }
        const costRaw =
          reading.costEstimate !== undefined
            ? Number(reading.costEstimate)
            : undefined;
        halfHourlyReadings.push({
          startAt: reading.startAt,
          endAt: reading.endAt || reading.startAt,
          kwh,
          costYen:
            costRaw !== undefined && Number.isFinite(costRaw)
              ? costRaw
              : undefined,
        });
      }
    }
  }
  return halfHourlyReadings;
}

function extractKrakenBillRecords(
  account: RawKrakenAccountPayload["account"],
  accountNumber: string,
): OctopusBillRecord[] {
  const bills: OctopusBillRecord[] = [];
  for (const edge of account?.bills?.edges ?? []) {
    const node = edge.node;
    if (!node) continue;
    const amount = Number(node.totalCharges?.grossTotal);
    const issuedDate = (node.issuedDate || node.toDate || "").slice(0, 10);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(issuedDate) ||
      !Number.isFinite(amount) ||
      amount <= 0
    ) {
      continue;
    }
    bills.push({
      id: node.id || `${accountNumber}-${issuedDate}-${Math.round(amount)}`,
      issuedDate,
      fromDate: node.fromDate?.slice(0, 10),
      toDate: node.toDate?.slice(0, 10),
      amountYen: Math.round(amount),
      description:
        node.fromDate && node.toDate
          ? `電気料金（${node.fromDate.slice(0, 10)}〜${node.toDate.slice(0, 10)}）`
          : "電気料金請求",
    });
  }
  return bills;
}

/** Kraken GraphQL レスポンスを `OctopusEnergyDataset` へ正規化する */
function normalizeKrakenAccountPayload(
  payload: RawKrakenAccountPayload,
  fallbackAccountNumber: string,
  unitPriceYenPerKwh: number = 31,
): OctopusEnergyDataset {
  const account = payload.account;
  const accountNumber = account?.number || fallbackAccountNumber;
  const halfHourlyReadings = extractKrakenHalfHourlyReadings(account);
  const bills = extractKrakenBillRecords(account, accountNumber);

  return {
    accountNumber,
    halfHourlyReadings,
    dailyUsages: aggregateHalfHourlyToDaily(
      halfHourlyReadings,
      unitPriceYenPerKwh,
    ),
    bills,
  };
}

/** ローカル検証用 JSON ファイル（Kraken 形式または簡易形式）を `OctopusEnergyDataset` へ変換する */
export function parseOctopusJsonFallback(
  jsonText: string,
  unitPriceYenPerKwh: number = 31,
): OctopusEnergyDataset {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("JSON ファイルの構文が正しくありません。");
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error(
      "有効なオクトパスエナジー JSON オブジェクトではありません。",
    );
  }

  const obj = parsed as Record<string, unknown>;

  // Kraken GraphQL レスポンス形式（{ data: { account: ... } } または { account: ... }）
  const rawData = obj["data"];
  if (rawData && typeof rawData === "object") {
    const dataObj = rawData as RawKrakenAccountPayload;
    if (dataObj.account) {
      return normalizeKrakenAccountPayload(
        dataObj,
        "local-sample",
        unitPriceYenPerKwh,
      );
    }
  }
  const rawAccount = obj["account"];
  if (rawAccount && typeof rawAccount === "object") {
    return normalizeKrakenAccountPayload(
      obj,
      "local-sample",
      unitPriceYenPerKwh,
    );
  }

  // 簡易ローカル JSON 形式（{ accountNumber, halfHourlyReadings, dailyUsages, bills }）
  const rawAccountNumber = obj["accountNumber"];
  const accountNumber =
    typeof rawAccountNumber === "string" && rawAccountNumber.trim()
      ? rawAccountNumber.trim()
      : "local-sample";

  const rawHalfHourly = obj["halfHourlyReadings"];
  const halfHourlyReadings: OctopusHalfHourlyReading[] = Array.isArray(
    rawHalfHourly,
  )
    ? rawHalfHourly
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === "object"),
        )
        .map((item) => {
          const startAt = toScalarString(item["startAt"]);
          const rawCostYen = item["costYen"];
          return {
            startAt,
            endAt: toScalarString(item["endAt"], startAt),
            kwh: Number(item["kwh"] ?? item["value"] ?? 0),
            costYen:
              rawCostYen !== undefined && Number.isFinite(Number(rawCostYen))
                ? Number(rawCostYen)
                : undefined,
          };
        })
        .filter(
          (r) => /^\d{4}-\d{2}-\d{2}/.test(r.startAt) && Number.isFinite(r.kwh),
        )
    : [];

  const rawDailyUsages = obj["dailyUsages"];
  let dailyUsages: OctopusDailyUsage[] = Array.isArray(rawDailyUsages)
    ? rawDailyUsages
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === "object"),
        )
        .map((item) => {
          const totalKwh = Number(item["totalKwh"] ?? item["kwh"] ?? 0);
          const rawEstimated = item["estimatedYen"];
          return {
            date: toScalarString(item["date"]).slice(0, 10),
            totalKwh: Math.round(totalKwh * 100) / 100,
            readingCount: Number(item["readingCount"] ?? 48),
            estimatedYen:
              rawEstimated !== undefined &&
              Number.isFinite(Number(rawEstimated))
                ? Math.round(Number(rawEstimated))
                : Math.round(totalKwh * unitPriceYenPerKwh),
          };
        })
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date))
    : [];

  if (dailyUsages.length === 0 && halfHourlyReadings.length > 0) {
    dailyUsages = aggregateHalfHourlyToDaily(
      halfHourlyReadings,
      unitPriceYenPerKwh,
    );
  }

  const rawBills = obj["bills"];
  const bills: OctopusBillRecord[] = Array.isArray(rawBills)
    ? rawBills
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === "object"),
        )
        .map((item, idx) => {
          const rawFromDate = item["fromDate"];
          const rawToDate = item["toDate"];
          const rawDesc = item["description"];
          return {
            id: toScalarString(item["id"], `bill-${idx + 1}`),
            issuedDate: toScalarString(
              item["issuedDate"],
              toScalarString(item["date"]),
            ).slice(0, 10),
            fromDate:
              typeof rawFromDate === "string"
                ? rawFromDate.slice(0, 10)
                : undefined,
            toDate:
              typeof rawToDate === "string"
                ? rawToDate.slice(0, 10)
                : undefined,
            amountYen: Math.round(
              Number(item["amountYen"] ?? item["amount"] ?? 0),
            ),
            description: typeof rawDesc === "string" ? rawDesc : "電気料金請求",
          };
        })
        .filter(
          (b) =>
            /^\d{4}-\d{2}-\d{2}$/.test(b.issuedDate) &&
            Number.isFinite(b.amountYen) &&
            b.amountYen > 0,
        )
    : [];

  return {
    accountNumber,
    halfHourlyReadings,
    dailyUsages,
    bills,
  };
}

/** オクトパスエナジー コネクター実装 */
export const octopusEnergyConnector: DataConnector<
  OctopusEnergyDataset,
  OctopusConnectorOptions
> = {
  id: "octopus-energy",
  name: "オクトパスエナジー（公開 API）",
  kind: "api",
  source: "api",
  description:
    "オクトパスエナジーの電力使用量（30分値・日次集計）と請求データを取得し、電気代取引または概算記録として取り込みます。",

  parse(
    dataset: OctopusEnergyDataset,
    options: OctopusConnectorOptions = {},
  ): ConnectorResult {
    const now = options.now ?? new Date().toISOString();
    const events: RawEvent[] = [];
    const discarded: ImporterDiscardItem[] = [];
    const warnings: string[] = [...(dataset.warnings ?? [])];

    // 1. 確定請求データを RawEvent 化
    for (const bill of dataset.bills) {
      if (bill.amountYen <= 0) {
        discarded.push({
          label: `請求 ${bill.id}`,
          reason: "請求額が 0 円以下のためスキップしました。",
        });
        continue;
      }
      events.push({
        id: crypto.randomUUID(),
        source: "api",
        externalId: `octopus:bill:${dataset.accountNumber}:${bill.id}`,
        importedAt: now,
        occurredDate: bill.issuedDate,
        amount: -Math.abs(bill.amountYen),
        payee: "オクトパスエナジー",
        description: bill.description || "電気料金（確定請求）",
        accountId: options.accountId,
        payload: {
          connectorId: this.id,
          recordType: "bill",
          accountNumber: dataset.accountNumber,
          billId: bill.id,
          fromDate: bill.fromDate,
          toDate: bill.toDate,
          categoryHint: "水道・光熱・通信",
        },
      });
    }

    // 2. 日次概算を RawEvent 化（請求が無い場合、または明示指定時）
    const shouldIncludeDaily =
      options.includeDailyEstimates ?? dataset.bills.length === 0;
    if (shouldIncludeDaily) {
      for (const day of dataset.dailyUsages) {
        if (day.estimatedYen <= 0) {
          continue;
        }
        events.push({
          id: crypto.randomUUID(),
          source: "api",
          externalId: `octopus:daily:${dataset.accountNumber}:${day.date}`,
          importedAt: now,
          occurredDate: day.date,
          amount: -Math.abs(day.estimatedYen),
          payee: "オクトパスエナジー（概算）",
          description: `電気使用量 ${day.totalKwh.toFixed(2)} kWh（${day.readingCount}コマ集計）`,
          accountId: options.accountId,
          payload: {
            connectorId: this.id,
            recordType: "daily_estimate",
            accountNumber: dataset.accountNumber,
            totalKwh: day.totalKwh,
            readingCount: day.readingCount,
            categoryHint: "水道・光熱・通信",
          },
        });
      }
    }

    if (events.length === 0) {
      warnings.push(
        "取り込み対象となる請求データまたは日次電力使用量が見つかりませんでした。",
      );
    }

    return {
      connectorId: this.id,
      kind: this.kind,
      source: this.source,
      events,
      discarded,
      warnings,
      suggestedAccounts: [],
      suggestedCategories: [
        {
          name: "水道・光熱・通信",
          kind: "expense",
          color: "#4db6ac",
          icon: "bolt",
        },
      ],
      metadata: {
        accountNumber: dataset.accountNumber,
        dailyCount: dataset.dailyUsages.length,
        billCount: dataset.bills.length,
        totalKwh:
          Math.round(
            dataset.dailyUsages.reduce((acc, d) => acc + d.totalKwh, 0) * 100,
          ) / 100,
      },
    };
  },
};
