import { describe, expect, test } from "bun:test";
import { isFolderSyncSupported } from "../src/core/connectors/folderSync";
import {
  inferAccountCategoryFromInstitution,
  moneyForwardCsvConnector,
} from "../src/core/connectors/moneyForwardCsv";
import {
  buildConnectorImportPreview,
  filterMissingSuggestedAccounts,
  filterMissingSuggestedCategories,
} from "../src/core/connectors/types";
import { createDefaultAccounts, createDefaultCategories } from "../src/core/db";
import { DEFAULT_ACCOUNT_CATEGORY_IDS } from "../src/core/types";

const SAMPLE_MF_CSV = [
  "計算対象,日付,内容,金額（円）,保有金融機関,大項目,中項目,メモ,振替,ID",
  "1,2026/05/01,スーパーABC,-3200,楽天カード,食費,食料品,週末買い物,0,MF-001",
  "1,2026/05/02,給与振込,250000,住信SBIネット銀行,収入,給与,,0,MF-002",
  "0,2026/05/03,ICOCAチャージ,-5000,住信SBIネット銀行,未分類,未分類,オートチャージ,1,MF-003",
  "1,2026/05/04,書籍購入,-1800,モバイルICOCA,教養・教育,書籍,技術書,0,MF-004",
  "1,2026/05/01,スーパーABC重複,-3200,楽天カード,食費,食料品,,0,MF-001",
].join("\n");

describe("connectors: MoneyForward ME CSV コネクター", () => {
  test("標準 10 列をパースし固有 ID 重複排除・口座/カテゴリ補完候補を生成する", async () => {
    const encoder = new TextEncoder();
    const buffer = encoder.encode(SAMPLE_MF_CSV).buffer;

    const result = await moneyForwardCsvConnector.parse(buffer, {
      existingAccounts: createDefaultAccounts(),
      now: "2026-05-10T00:00:00.000Z",
    });

    // MF-001 の重複行は破棄され 4 件になる
    expect(result.events).toHaveLength(4);
    expect(result.discarded).toHaveLength(1);
    expect(result.events[0].source).toBe("moneyforward-csv");
    expect(result.events[0].externalId).toBe("MF-001");
    expect(result.events[0].occurredDate).toBe("2026-05-01");
    expect(result.events[0].amount).toBe(-3200);
    expect(result.events[0].payee).toBe("スーパーABC");
    expect(result.events[0].payload.categoryHint).toBe("食費");
    expect(result.events[0].payload.minorCategory).toBe("食料品");

    // 振替行も保持され isTransfer=true / isTransferHint=true が付く
    const transferEv = result.events.find((e) => e.externalId === "MF-003");
    expect(transferEv).toBeDefined();
    expect(transferEv?.payload.isTransfer).toBe(true);
    expect(transferEv?.payload.isTransferHint).toBe(true);

    // 未登録口座の口座カテゴリ推定
    const suggestedAccNames = result.suggestedAccounts.map((a) => a.name);
    expect(suggestedAccNames).toContain("楽天カード");
    expect(suggestedAccNames).toContain("住信SBIネット銀行");
    expect(suggestedAccNames).toContain("モバイルICOCA");
    expect(inferAccountCategoryFromInstitution("楽天カード").categoryId).toBe(
      DEFAULT_ACCOUNT_CATEGORY_IDS.credit,
    );
    expect(
      inferAccountCategoryFromInstitution("モバイルICOCA").categoryId,
    ).toBe(DEFAULT_ACCOUNT_CATEGORY_IDS.emoney);
    expect(
      inferAccountCategoryFromInstitution("住信SBIネット銀行").categoryId,
    ).toBe(DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash);

    // 既存カテゴリ（食費）は除外され、未登録カテゴリ（教養・教育・収入）が補完候補に残る
    const missingCats = filterMissingSuggestedCategories(
      result.suggestedCategories,
      createDefaultCategories(),
    );
    expect(missingCats.some((c) => c.name === "教養・教育")).toBe(true);
    expect(missingCats.some((c) => c.name === "食費")).toBe(false);
  });

  test("既存取り込み済み externalId と照合し冪等に重複スキップされる", async () => {
    const first = await moneyForwardCsvConnector.parse(SAMPLE_MF_CSV, {
      existingAccounts: createDefaultAccounts(),
      now: "2026-05-10T00:00:00.000Z",
    });
    const firstPreview = buildConnectorImportPreview(first, [], [], {
      accounts: createDefaultAccounts(),
      categories: createDefaultCategories(),
    });
    expect(firstPreview.acceptedRawEvents).toHaveLength(4);
    expect(firstPreview.skippedAlreadyImportedCount).toBe(0);

    // 2 回目の取り込みでは全件が重複スキップされる
    const secondPreview = buildConnectorImportPreview(
      first,
      firstPreview.transactionsToCreate,
      firstPreview.acceptedRawEvents,
      {
        accounts: createDefaultAccounts(),
        categories: createDefaultCategories(),
      },
    );
    expect(secondPreview.acceptedRawEvents).toHaveLength(0);
    expect(secondPreview.skippedAlreadyImportedCount).toBe(4);
  });

  test("未登録口座フィルタは既存口座名（大文字小文字無視）を除外する", () => {
    const existing = createDefaultAccounts();
    const missing = filterMissingSuggestedAccounts(
      [
        { name: "現金", categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash },
        {
          name: "新規ネット銀行",
          categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
        },
        {
          name: "新規ネット銀行",
          categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
        },
      ],
      existing,
    );
    expect(missing).toHaveLength(1);
    expect(missing[0].name).toBe("新規ネット銀行");
  });

  test("非ブラウザ環境でフォルダ同期サポート判定が安全に false を返す", () => {
    expect(isFolderSyncSupported()).toBe(false);
  });

  test("メモ空欄や内容同一時に二重表記にならず、中項目の冗長連結も行わない", async () => {
    const csv = [
      "計算対象,日付,内容,金額（円）,保有金融機関,大項目,中項目,メモ,振替,ID",
      "1,2026/05/10,カード,-1000,楽天カード,日用品,日用品,,0,MF-DUP-1",
      "1,2026/05/11,移動,-500,モバイルICOCA,交通費,未分類,移動,0,MF-DUP-2",
      "1,2026/05/12,カフェ,-600,現金,食費,カフェ,打ち合わせ,0,MF-DUP-3",
    ].join("\n");

    const result = await moneyForwardCsvConnector.parse(csv, {
      existingAccounts: createDefaultAccounts(),
      now: "2026-05-15T00:00:00.000Z",
    });

    expect(result.events).toHaveLength(3);
    // メモ空欄 & 中項目が大項目と同名 -> description は空、minorCategory も省略
    expect(result.events[0].payee).toBe("カード");
    expect(result.events[0].description).toBe("");
    expect(result.events[0].payload.minorCategory).toBeUndefined();

    // メモが内容と同一文字列 -> description は空
    expect(result.events[1].payee).toBe("移動");
    expect(result.events[1].description).toBe("");
    expect(result.events[1].payload.minorCategory).toBeUndefined();

    // 中項目が大項目と異なりメモも異なる -> 両方正しく保持
    expect(result.events[2].payee).toBe("カフェ");
    expect(result.events[2].description).toBe("打ち合わせ");
    expect(result.events[2].payload.minorCategory).toBe("カフェ");
  });
});
