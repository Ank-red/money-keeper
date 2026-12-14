/**
 * PC 向け FeliCa（WebUSB）先行コネクター
 *
 * `'usb' in navigator` 対応環境（デスクトップ Chromium 等）において、
 * Sony PaSoRi RC-S380 等の非接触 IC カードリーダーから交通系 IC カード
 * （FeliCa サイバネ規格の平文履歴ブロック: System Code 0x0003 / Service Code 0x090f）の
 * 残高・直近履歴（最大 20 件）を読み取り、差分を共通 `RawEvent[]` へ変換する実験的コネクター。
 * 生のカード IDm は保存せず SHA-256 先頭ハッシュのみを重複排除キーとして使用する。
 */

import type { ConnectorResult, DataConnector } from "./connectorContract";
import type {
  FelicaCardType,
  IcocaHistoryRecord,
  ImporterDiscardItem,
} from "./importerTypes";
import type { RawEvent } from "./types";

/** Sony PaSoRi 代表デバイスの WebUSB フィルタ */
export const FELICA_WEBUSB_FILTERS: ReadonlyArray<{
  vendorId: number;
  productId: number;
}> = [
  { vendorId: 0x054c, productId: 0x06c1 }, // RC-S380/S
  { vendorId: 0x054c, productId: 0x06c3 }, // RC-S380/P
  { vendorId: 0x054c, productId: 0x0dc8 }, // RC-S300/S
  { vendorId: 0x054c, productId: 0x0dc9 }, // RC-S300/P
];

/** サイバネ規格の交通系 IC システムコードおよび履歴サービスコード */
const CYBERNE_SYSTEM_CODE = [0x00, 0x03] as const;
const CYBERNE_HISTORY_SERVICE_CODE_LE = [0x0f, 0x09] as const;
const MAX_HISTORY_BLOCKS = 20;

interface WebUsbEndpointLike {
  endpointNumber: number;
  direction: "in" | "out";
  packetSize: number;
}

interface WebUsbInterfaceLike {
  interfaceNumber: number;
  alternate: {
    endpoints: readonly WebUsbEndpointLike[];
  };
}

interface WebUsbDeviceLike {
  productName?: string;
  vendorId: number;
  productId: number;
  configuration: {
    configurationValue: number;
    interfaces: readonly WebUsbInterfaceLike[];
  } | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface(interfaceNumber: number): Promise<void>;
  transferOut(
    endpointNumber: number,
    data: Uint8Array,
  ): Promise<{ status: string; bytesWritten: number }>;
  transferIn(
    endpointNumber: number,
    length: number,
  ): Promise<{ status: string; data?: DataView }>;
}

interface WebUsbNavigatorLike {
  usb?: {
    requestDevice(options: {
      filters: ReadonlyArray<{ vendorId: number; productId?: number }>;
    }): Promise<WebUsbDeviceLike>;
  };
}

/** 読み取り結果全体 */
export interface FelicaReadSnapshot {
  cardType: FelicaCardType;
  cardKeyHash: string;
  latestBalance: number | null;
  records: IcocaHistoryRecord[];
  deviceName?: string;
}

/** FeliCa コネクターオプション */
export interface FelicaConnectorOptions {
  accountId?: string;
  cardType?: FelicaCardType;
  now?: string;
}

/** 現在のブラウザが WebUSB に対応しているか判定する */
export function isFelicaWebUsbSupported(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  return (
    "usb" in navigator &&
    Boolean((navigator as Navigator & WebUsbNavigatorLike).usb)
  );
}

/** 生 IDm バイト列から不可逆な短縮識別ハッシュ（16進 16 文字）を生成する */
export async function hashFelicaIdm(idm: Uint8Array): Promise<string> {
  const normalized = new Uint8Array(idm);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", normalized);
    return Array.from(new Uint8Array(digest).slice(0, 8))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  let hash = 2166136261;
  for (const byte of normalized) {
    hash ^= byte;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** FeliCa サイバネ規格の処理種別コードを分類する */
function classifyCyberneProcess(
  processCode: number,
): IcocaHistoryRecord["processType"] {
  // 0x02: チャージ, 0x07: 新規, 0x14/0x15: オートチャージ, 0x46: 物販等
  if (
    processCode === 0x02 ||
    processCode === 0x14 ||
    processCode === 0x15 ||
    processCode === 0x16 ||
    processCode === 0x17
  ) {
    return "charge";
  }
  if (processCode === 0x46 || processCode === 0x48 || processCode === 0x49) {
    return "shopping";
  }
  if (
    processCode === 0x01 ||
    processCode === 0x03 ||
    processCode === 0x04 ||
    processCode === 0x05 ||
    processCode === 0x06 ||
    processCode === 0x08 ||
    processCode === 0x09 ||
    processCode === 0x0d ||
    processCode === 0x0f ||
    processCode === 0x13
  ) {
    return "fare";
  }
  if (processCode === 0x4b || processCode === 0x0b) {
    return "refund";
  }
  return "other";
}

/** 処理種別に対応する日本語ラベルを返す */
export function getFelicaProcessLabel(
  processType: IcocaHistoryRecord["processType"],
): string {
  switch (processType) {
    case "fare":
      return "鉄道・バス乗車";
    case "shopping":
      return "電子マネー物販";
    case "charge":
      return "IC カードチャージ";
    case "refund":
      return "払い戻し・返金";
    default:
      return "IC カード利用";
  }
}

/**
 * FeliCa サイバネ規格の 16 バイト履歴ブロック 1 件をパースする
 */
export function parseFelicaCyberneHistoryBlock(
  block: Uint8Array,
  cardKeyHash: string,
): Omit<IcocaHistoryRecord, "amountDelta"> | null {
  if (block.length < 16) {
    return null;
  }
  // 全バイト 0x00 は未使用ブロック
  if (block.every((b) => b === 0)) {
    return null;
  }

  const machineTypeCode = block[0];
  const processCode = block[1];
  const dateRaw = (block[4] << 8) | block[5];
  const year = 2000 + ((dateRaw >> 9) & 0x7f);
  const month = (dateRaw >> 5) & 0x0f;
  const day = dateRaw & 0x1f;

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const occurredDate = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const entryCode = ((block[6] << 8) | block[7])
    .toString(16)
    .padStart(4, "0")
    .toUpperCase();
  const exitCode = ((block[8] << 8) | block[9])
    .toString(16)
    .padStart(4, "0")
    .toUpperCase();
  const balanceAfter = block[10] | (block[11] << 8); // リトルエンディアン
  const sequenceId = (block[13] << 8) | block[14]; // ビッグエンディアン
  const processType = classifyCyberneProcess(processCode);

  return {
    sequenceId,
    processType,
    machineTypeCode,
    occurredDate,
    entryStation: entryCode !== "0000" ? `駅コード:${entryCode}` : undefined,
    exitStation: exitCode !== "0000" ? `駅コード:${exitCode}` : undefined,
    balanceAfter,
    cardKeyHash,
  };
}

/**
 * 新しい順に並んだ 16 バイト履歴ブロック配列から残高差分（`amountDelta`）付きの履歴レコード群を復元する
 */
export function decodeFelicaHistoryBlocks(
  blocksNewestFirst: readonly Uint8Array[],
  cardKeyHash: string,
): IcocaHistoryRecord[] {
  const parsed: Array<Omit<IcocaHistoryRecord, "amountDelta">> = [];
  for (const block of blocksNewestFirst) {
    const item = parseFelicaCyberneHistoryBlock(block, cardKeyHash);
    if (item) {
      parsed.push(item);
    }
  }

  const records: IcocaHistoryRecord[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const current = parsed[i];
    const older = parsed[i + 1];
    // 1 つ古い履歴との残高差分から増減額を算出（最古の 1 件は差分算出不可のため 0）
    const amountDelta = older ? current.balanceAfter - older.balanceAfter : 0;
    records.push({
      ...current,
      amountDelta,
    });
  }
  return records;
}

/**
 * 検証・デバッグ用：16 バイト（32 HEX 文字）改行区切りテキストから履歴ブロックをデコードする
 */
export function parseFelicaHexDump(
  hexText: string,
  cardKeyHash: string = "local-dump",
  cardType: FelicaCardType = "icoca",
): FelicaReadSnapshot {
  const lines = hexText
    .split(/\r?\n/)
    .map((line) => line.replace(/[^0-9a-fA-F]/g, ""))
    .filter((hex) => hex.length >= 32);

  const blocks = lines.map((hex) => {
    const bytes = new Uint8Array(16);
    for (let i = 0; i < 16; i++) {
      bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
  });

  const records = decodeFelicaHistoryBlocks(blocks, cardKeyHash);
  return {
    cardType,
    cardKeyHash,
    latestBalance: records[0]?.balanceAfter ?? null,
    records,
    deviceName: "HEX ダンプ検証",
  };
}

// =============================================================================
// RC-S380 (PN533) WebUSB 通信フレーム構築ヘルパー
// =============================================================================

function buildRcS380Frame(payload: Uint8Array): Uint8Array {
  const len = payload.length;
  const lenL = len & 0xff;
  const lenH = (len >> 8) & 0xff;
  const lcs = (256 - ((lenL + lenH) & 0xff)) & 0xff;
  let sum = 0;
  for (const b of payload) {
    sum = (sum + b) & 0xff;
  }
  const dcs = (256 - sum) & 0xff;

  const frame = new Uint8Array(10 + len);
  frame[0] = 0x00;
  frame[1] = 0x00;
  frame[2] = 0xff;
  frame[3] = 0xff;
  frame[4] = 0xff;
  frame[5] = lenL;
  frame[6] = lenH;
  frame[7] = lcs;
  frame.set(payload, 8);
  frame[8 + len] = dcs;
  frame[9 + len] = 0x00;
  return frame;
}

const RC_S380_ACK_FRAME = new Uint8Array([0x00, 0x00, 0xff, 0x00, 0xff, 0x00]);

function extractRcS380ResponsePayload(raw: Uint8Array): Uint8Array | null {
  // 拡張フレームヘッダ 00 00 FF FF FF lenL lenH lcs <payload> dcs 00 を探索
  for (let i = 0; i + 10 <= raw.length; i++) {
    if (
      raw[i] === 0x00 &&
      raw[i + 1] === 0x00 &&
      raw[i + 2] === 0xff &&
      raw[i + 3] === 0xff &&
      raw[i + 4] === 0xff
    ) {
      const len = raw[i + 5] | (raw[i + 6] << 8);
      if (i + 8 + len <= raw.length) {
        return raw.slice(i + 8, i + 8 + len);
      }
    }
  }
  return null;
}

async function sendRcS380Command(
  device: WebUsbDeviceLike,
  epOut: number,
  epIn: number,
  payload: Uint8Array,
): Promise<Uint8Array> {
  await device.transferOut(epOut, buildRcS380Frame(payload));
  // 1 回目は ACK
  await device.transferIn(epIn, 64);
  // 2 回目が本体レスポンス
  const res = await device.transferIn(epIn, 512);
  if (!res.data) {
    throw new Error("カードリーダーから応答を受信できませんでした。");
  }
  const raw = new Uint8Array(
    res.data.buffer,
    res.data.byteOffset,
    res.data.byteLength,
  );
  const extracted = extractRcS380ResponsePayload(raw);
  if (!extracted) {
    throw new Error("カードリーダーの応答フレームを解釈できませんでした。");
  }
  return extracted;
}

/**
 * WebUSB 経由で Sony PaSoRi RC-S380 に接続し、交通系 IC カードの平文履歴を読み取る
 */
export async function readFelicaViaWebUsb(
  cardType: FelicaCardType = "icoca",
): Promise<FelicaReadSnapshot> {
  if (!isFelicaWebUsbSupported()) {
    throw new Error("お使いのブラウザは WebUSB に対応していません。");
  }
  const usb = (navigator as Navigator & WebUsbNavigatorLike).usb;
  if (!usb) {
    throw new Error("WebUSB API を利用できません。");
  }

  const device = await usb.requestDevice({
    filters: [...FELICA_WEBUSB_FILTERS],
  });

  await device.open();
  let interfaceNumber = 0;
  try {
    if (!device.configuration) {
      await device.selectConfiguration(1);
    }
    const iface = device.configuration?.interfaces[0];
    if (!iface) {
      throw new Error("USB インターフェースが見つかりませんでした。");
    }
    interfaceNumber = iface.interfaceNumber;
    await device.claimInterface(interfaceNumber);

    const outEp = iface.alternate.endpoints.find((e) => e.direction === "out");
    const inEp = iface.alternate.endpoints.find((e) => e.direction === "in");
    if (!outEp || !inEp) {
      throw new Error("USB 通信エンドポイントの取得に失敗しました。");
    }

    // 1. ACK + SetCommandType (0x01) + InSetRF (FeliCa 212kbps) + InSetProtocol
    await device.transferOut(outEp.endpointNumber, RC_S380_ACK_FRAME);
    await sendRcS380Command(
      device,
      outEp.endpointNumber,
      inEp.endpointNumber,
      new Uint8Array([0xd6, 0x2a, 0x01]),
    );
    await sendRcS380Command(
      device,
      outEp.endpointNumber,
      inEp.endpointNumber,
      new Uint8Array([0xd6, 0x00, 0x01, 0x01, 0x0f, 0x01]),
    );
    await sendRcS380Command(
      device,
      outEp.endpointNumber,
      inEp.endpointNumber,
      new Uint8Array([
        0xd6, 0x02, 0x00, 0x18, 0x01, 0x01, 0x02, 0x01, 0x03, 0x00, 0x04, 0x00,
        0x05, 0x00, 0x06, 0x00, 0x07, 0x08, 0x08, 0x00, 0x09, 0x00, 0x0a, 0x00,
        0x0b, 0x00, 0x0c, 0x00, 0x0e, 0x04, 0x0f, 0x00, 0x10, 0x00, 0x11, 0x00,
        0x12, 0x00, 0x13, 0x06,
      ]),
    );

    // 2. Polling (0x00) for Cyberne System Code 0x0003
    const pollCmd = new Uint8Array([
      0xd6,
      0x04,
      0x6e,
      0x00,
      0x06,
      0x00,
      CYBERNE_SYSTEM_CODE[0],
      CYBERNE_SYSTEM_CODE[1],
      0x01,
      0x00,
    ]);
    const pollRes = await sendRcS380Command(
      device,
      outEp.endpointNumber,
      inEp.endpointNumber,
      pollCmd,
    );
    // 応答の中から 0x01 (Polling response code) を探して 8 バイト IDm を抽出
    const pollIdx = pollRes.indexOf(0x01);
    if (pollIdx < 0 || pollIdx + 9 > pollRes.length) {
      throw new Error(
        "カードリーダー上に交通系 IC カードが検出されませんでした。カードをかざした状態で再試行してください。",
      );
    }
    const idm = pollRes.slice(pollIdx + 1, pollIdx + 9);
    const cardKeyHash = await hashFelicaIdm(idm);

    // 3. Read Without Encryption (0x06) で履歴ブロックを 4 件ずつ最大 20 件取得
    const rawBlocks: Uint8Array[] = [];
    for (let startBlock = 0; startBlock < MAX_HISTORY_BLOCKS; startBlock += 4) {
      const count = Math.min(4, MAX_HISTORY_BLOCKS - startBlock);
      const felicaFrame = new Uint8Array(14 + count * 2);
      felicaFrame[0] = felicaFrame.length;
      felicaFrame[1] = 0x06; // Read Without Encryption
      felicaFrame.set(idm, 2);
      felicaFrame[10] = 0x01; // Service count = 1
      felicaFrame[11] = CYBERNE_HISTORY_SERVICE_CODE_LE[0];
      felicaFrame[12] = CYBERNE_HISTORY_SERVICE_CODE_LE[1];
      felicaFrame[13] = count;
      for (let b = 0; b < count; b++) {
        felicaFrame[14 + b * 2] = 0x80; // 2-byte block list element
        felicaFrame[15 + b * 2] = startBlock + b;
      }

      const cmd = new Uint8Array(4 + felicaFrame.length);
      cmd[0] = 0xd6;
      cmd[1] = 0x04;
      cmd[2] = 0x6e;
      cmd[3] = 0x00;
      cmd.set(felicaFrame, 4);

      const readRes = await sendRcS380Command(
        device,
        outEp.endpointNumber,
        inEp.endpointNumber,
        cmd,
      );
      const resCodeIdx = readRes.indexOf(0x07);
      if (resCodeIdx < 0 || resCodeIdx + 12 > readRes.length) {
        break;
      }
      const statusFlag1 = readRes[resCodeIdx + 9];
      const statusFlag2 = readRes[resCodeIdx + 10];
      if (statusFlag1 !== 0x00 || statusFlag2 !== 0x00) {
        break;
      }
      const numBlocks = readRes[resCodeIdx + 11];
      const dataStart = resCodeIdx + 12;
      for (let b = 0; b < numBlocks; b++) {
        const offset = dataStart + b * 16;
        if (offset + 16 <= readRes.length) {
          rawBlocks.push(readRes.slice(offset, offset + 16));
        }
      }
      if (numBlocks < count) {
        break;
      }
    }

    // RF OFF
    await sendRcS380Command(
      device,
      outEp.endpointNumber,
      inEp.endpointNumber,
      new Uint8Array([0xd6, 0x06, 0x00]),
    );

    const records = decodeFelicaHistoryBlocks(rawBlocks, cardKeyHash);
    return {
      cardType,
      cardKeyHash,
      latestBalance: records[0]?.balanceAfter ?? null,
      records,
      deviceName: device.productName || "FeliCa リーダー",
    };
  } finally {
    try {
      await device.releaseInterface(interfaceNumber);
    } catch {
      // ignore
    }
    try {
      await device.close();
    } catch {
      // ignore
    }
  }
}

/**
 * FeliCa WebUSB 先行コネクター実装
 */
export const felicaWebUsbConnector: DataConnector<
  FelicaReadSnapshot,
  FelicaConnectorOptions
> = {
  id: "felica-webusb",
  name: "FeliCa (WebUSB) 交通系 IC",
  kind: "felica",
  source: "felica",
  description:
    "WebUSB 対応リーダー（Sony PaSoRi RC-S380 等）から交通系 IC の残高・直近履歴を読み取り、差分を取り込みます。",
  isSupported: isFelicaWebUsbSupported,

  parse(
    snapshot: FelicaReadSnapshot,
    options: FelicaConnectorOptions = {},
  ): ConnectorResult {
    const now = options.now ?? new Date().toISOString();
    const cardType = options.cardType ?? snapshot.cardType;
    const events: RawEvent[] = [];
    const discarded: ImporterDiscardItem[] = [];
    const warnings: string[] = [];

    for (const rec of snapshot.records) {
      if (rec.amountDelta === 0) {
        discarded.push({
          label: `${rec.occurredDate} 連番 #${rec.sequenceId}`,
          reason:
            "最古の履歴ブロックまたは残高変動 0 円のため差分計算対象外としてスキップしました。",
        });
        continue;
      }

      const processLabel = getFelicaProcessLabel(rec.processType);
      const stationInfo =
        rec.entryStation && rec.exitStation
          ? `${rec.entryStation} → ${rec.exitStation}`
          : rec.entryStation || rec.exitStation || "";

      const categoryHint =
        rec.processType === "fare"
          ? "交通費"
          : rec.processType === "shopping"
            ? "食費"
            : undefined;

      events.push({
        id: crypto.randomUUID(),
        source: "felica",
        externalId: `felica:${rec.cardKeyHash}:${rec.sequenceId}`,
        importedAt: now,
        occurredDate: rec.occurredDate,
        amount: rec.amountDelta,
        payee: `${cardType.toUpperCase()} ${processLabel}`,
        description: [stationInfo, `残高 ¥${rec.balanceAfter.toLocaleString()}`]
          .filter(Boolean)
          .join(" / "),
        accountId: options.accountId,
        payload: {
          connectorId: this.id,
          cardType,
          cardKeyHash: rec.cardKeyHash,
          sequenceId: rec.sequenceId,
          processType: rec.processType,
          balanceAfter: rec.balanceAfter,
          isTransferHint: rec.processType === "charge",
          categoryHint,
        },
      });
    }

    if (events.length === 0) {
      warnings.push(
        "取り込み可能な残高変動履歴がありませんでした（2 件以上の履歴ブロックが必要です）。",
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
      suggestedCategories: [],
      metadata: {
        cardType,
        latestBalance: snapshot.latestBalance,
        totalBlocks: snapshot.records.length,
        deviceName: snapshot.deviceName,
      },
    };
  },
};
