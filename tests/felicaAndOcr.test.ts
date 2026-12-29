import { describe, expect, test } from "bun:test";
import {
  decodeFelicaHistoryBlocks,
  felicaWebUsbConnector,
  hashFelicaIdm,
  isFelicaWebUsbSupported,
  parseFelicaHexDump,
} from "../src/core/connectorFelicaWebUsb.ts";
import {
  ocrReceiptConnector,
  parseReceiptTextToDrafts,
  runGeminiVisionOcr,
} from "../src/core/connectorOcrReceipt.ts";

/** テスト用の 16 バイト FeliCa サイバネ履歴ブロックを生成する */
function buildCyberneBlock(params: {
  machineCode: number;
  processCode: number;
  year: number;
  month: number;
  day: number;
  balance: number;
  seq: number;
}): Uint8Array {
  const b = new Uint8Array(16);
  b[0] = params.machineCode;
  b[1] = params.processCode;
  const dateRaw =
    (((params.year - 2000) & 0x7f) << 9) |
    ((params.month & 0x0f) << 5) |
    (params.day & 0x1f);
  b[4] = (dateRaw >> 8) & 0xff;
  b[5] = dateRaw & 0xff;
  b[6] = 0x01;
  b[7] = 0x23;
  b[8] = 0x04;
  b[9] = 0x56;
  b[10] = params.balance & 0xff;
  b[11] = (params.balance >> 8) & 0xff;
  b[13] = (params.seq >> 8) & 0xff;
  b[14] = params.seq & 0xff;
  return b;
}

describe("connectors: FeliCa WebUSB 先行コネクター", () => {
  test("サイバネ規格 16 バイト履歴ブロックから残高差分と RawEvent を生成する", async () => {
    // 新しい順: [乗車(残高1780), 物販(残高2000), チャージ(残高2500), 最古(残高500)]
    const blocks = [
      buildCyberneBlock({
        machineCode: 0x16,
        processCode: 0x01, // 運賃乗車
        year: 2026,
        month: 5,
        day: 10,
        balance: 1780,
        seq: 103,
      }),
      buildCyberneBlock({
        machineCode: 0xc7,
        processCode: 0x46, // 物販
        year: 2026,
        month: 5,
        day: 9,
        balance: 2000,
        seq: 102,
      }),
      buildCyberneBlock({
        machineCode: 0x08,
        processCode: 0x02, // チャージ
        year: 2026,
        month: 5,
        day: 8,
        balance: 2500,
        seq: 101,
      }),
      buildCyberneBlock({
        machineCode: 0x16,
        processCode: 0x01,
        year: 2026,
        month: 5,
        day: 1,
        balance: 500,
        seq: 100,
      }),
    ];

    const idmHash = await hashFelicaIdm(
      new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]),
    );
    expect(idmHash).toHaveLength(16);

    const records = decodeFelicaHistoryBlocks(blocks, idmHash);
    expect(records).toHaveLength(4);
    expect(records[0]!.amountDelta).toBe(-220);
    expect(records[1]!.amountDelta).toBe(-500);
    expect(records[2]!.amountDelta).toBe(2000);
    expect(records[3]!.amountDelta).toBe(0);

    const result = await felicaWebUsbConnector.parse(
      {
        cardType: "icoca",
        cardKeyHash: idmHash,
        latestBalance: 1780,
        records,
      },
      { accountId: "acc-emoney", now: "2026-05-10T12:00:00.000Z" },
    );

    // 差分 0 の最古 1 件はスキップされ、3 件が RawEvent になる
    expect(result.events).toHaveLength(3);
    expect(result.discarded).toHaveLength(1);
    expect(result.events[0]!.externalId).toBe(`felica:${idmHash}:103`);
    expect(result.events[0]!.amount).toBe(-220);
    expect(result.events[0]!.payload.categoryHint).toBe("交通費");
    expect(result.events[2]!.amount).toBe(2000);
    expect(result.events[2]!.payload.isTransferHint).toBe(true);
  });

  test("HEX ダンプ文字列からも履歴をデコードでき、非ブラウザ環境で WebUSB 判定が false になる", () => {
    const b1 = buildCyberneBlock({
      machineCode: 0x16,
      processCode: 0x01,
      year: 2026,
      month: 5,
      day: 12,
      balance: 1000,
      seq: 2,
    });
    const b2 = buildCyberneBlock({
      machineCode: 0x16,
      processCode: 0x01,
      year: 2026,
      month: 5,
      day: 11,
      balance: 1240,
      seq: 1,
    });
    const toHex = (arr: Uint8Array) =>
      Array.from(arr)
        .map((x) => x.toString(16).padStart(2, "0"))
        .join("");

    const snap = parseFelicaHexDump(`${toHex(b1)}\n${toHex(b2)}`);
    expect(snap.latestBalance).toBe(1000);
    expect(snap.records[0]!.amountDelta).toBe(-240);
    expect(isFelicaWebUsbSupported()).toBe(false);
  });
});

describe("connectors: レシート・決済履歴スクショ OCR コネクター", () => {
  test("レシート OCR テキストから店舗名・日付・合計金額を抽出できる", () => {
    const receiptText = [
      "ファミリーマート広島駅店",
      "2026/05/12 18:32",
      "おにぎり ¥160",
      "緑茶 ¥130",
      "合計 ¥290",
      "お預り ¥1,000",
      "お釣り ¥710",
    ].join("\n");

    const drafts = parseReceiptTextToDrafts(receiptText, "2026-05-12");
    expect(drafts.length).toBeGreaterThanOrEqual(1);
    expect(drafts[0]!.payee).toBe("ファミリーマート広島駅店");
    expect(drafts[0]!.date).toBe("2026-05-12");
    expect(drafts[0]!.amount).toBe(290);
    expect(drafts[0]!.selected).toBe(true);
  });

  test("モバイル ICOCA 履歴スクショ風の複数行テキストから複数明細を抽出・確定変換できる", async () => {
    const icocaText = [
      "2026/05/10 乗車 広島駅 -¥240",
      "2026/05/09 物販 コンビニ -¥580",
      "2026/05/08 チャージ +¥3,000",
    ].join("\n");

    const drafts = parseReceiptTextToDrafts(icocaText, "2026-05-10");
    expect(drafts).toHaveLength(3);
    expect(drafts[0]!.amount).toBe(240);
    expect(drafts[0]!.direction).toBe("expense");
    expect(drafts[2]!.amount).toBe(3000);
    expect(drafts[2]!.direction).toBe("income");

    const result = await ocrReceiptConnector.parse(drafts, {
      accountId: "acc-emoney",
      engine: "local_tesseract",
      now: "2026-05-12T00:00:00.000Z",
    });
    expect(result.events).toHaveLength(3);
    expect(result.events[0]!.amount).toBe(-240);
    expect(result.events[2]!.amount).toBe(3000);
  });

  test("Gemini API 構造化抽出アダプターが複数明細 JSON をドラフトへ変換する", async () => {
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [
                        {
                          date: "2026-05-11",
                          payee: "JR西日本 ICOCA乗車",
                          amount: 330,
                          direction: "expense",
                          description: "広島→宮島口",
                          categoryHint: "交通費",
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    const fakeBlob = new Blob([new Uint8Array([137, 80, 78, 71])], {
      type: "image/png",
    });
    const out = await runGeminiVisionOcr(fakeBlob, "test-key", mockFetch);
    expect(out.engine).toBe("gemini_api");
    expect(out.drafts).toHaveLength(1);
    expect(out.drafts[0]!.payee).toBe("JR西日本 ICOCA乗車");
    expect(out.drafts[0]!.amount).toBe(330);
    expect(out.drafts[0]!.categoryHint).toBe("交通費");
  });
});
