import { describe, expect, test } from "bun:test";
import { isFolderSyncSupported } from "../src/core/connectors/folderSync";
import {
  inferAccountTypeFromInstitution,
  moneyForwardCsvConnector,
} from "../src/core/connectors/moneyForwardCsv";
import {
  buildConnectorImportPreview,
  filterMissingSuggestedAccounts,
  filterMissingSuggestedCategories,
} from "../src/core/connectors/types";
import { createDefaultAccounts, createDefaultCategories } from "../src/core/db";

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
    expect(result.events[0].externalId).toBe("mf:MF-001");
    expect(result.events[0].occurredDate).toBe("2026-05-01");
    expect(result.events[0].amount).toBe(-3200);
    expect(result.events[0].payee).toBe("スーパーABC");
    expect(result.events[0].payload.categoryHint).toBe("食費");

    // 振替行も保持され isTransferHint=true が付く
    const transferEv = result.events.find((e) => e.externalId === "mf:MF-003");
    expect(transferEv).toBeDefined();
    expect(transferEv?.payload.isTransferHint).toBe(true);

    // 未登録口座の種別推定
    const suggestedAccNames = result.suggestedAccounts.map((a) => a.name);
    expect(suggestedAccNames).toContain("楽天カード");
    expect(suggestedAccNames).toContain("住信SBIネット銀行");
    expect(suggestedAccNames).toContain("モバイルICOCA");
    expect(inferAccountTypeFromInstitution("楽天カード").type).toBe("credit");
    expect(inferAccountTypeFromInstitution("モバイルICOCA").type).toBe(
      "emoney",
    );
    expect(inferAccountTypeFromInstitution("住信SBIネット銀行").type).toBe(
      "bank",
    );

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
        { name: "現金", type: "cash" },
        { name: "新規ネット銀行", type: "bank" },
        { name: "新規ネット銀行", type: "bank" },
      ],
      existing,
    );
    expect(missing).toHaveLength(1);
    expect(missing[0].name).toBe("新規ネット銀行");
  });

  test("非ブラウザ環境でフォルダ同期サポート判定が安全に false を返す", () => {
    expect(isFolderSyncSupported()).toBe(false);
  });
});
