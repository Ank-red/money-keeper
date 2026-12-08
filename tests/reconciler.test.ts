import { describe, expect, test } from "bun:test";
import { createDefaultCategories } from "../src/core/db";
import { csvImporter } from "../src/core/importers/csvImporter";
import {
  findOrphanRawEvents,
  mergeTransactions,
  previewRawEventImport,
  rawEventToTransaction,
  reconcileTransactions,
  splitTransaction,
} from "../src/core/reconciler";
import {
  type Account,
  DEFAULT_CATEGORY_IDS,
  type RawEvent,
  type Transaction,
} from "../src/core/types";

const NOW = "2026-12-07T09:00:00.000Z";

const accounts: Account[] = [
  {
    id: "acc-bank",
    name: "メイン銀行",
    type: "bank",
    initialBalance: 200_000,
    sortOrder: 0,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "acc-debit",
    name: "デビットカード",
    type: "debit",
    initialBalance: 0,
    sortOrder: 1,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "acc-icoca",
    name: "ICOCA",
    type: "emoney",
    initialBalance: 1_000,
    sortOrder: 2,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "acc-credit",
    name: "クレジットカード",
    type: "credit",
    initialBalance: 0,
    sortOrder: 3,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
];

describe("reconciler: 重複明細名寄せ", () => {
  test("速報メールと確定 CSV の同一決済明細を非破壊で 1 件へ名寄せする", () => {
    const rawEmail: RawEvent = {
      id: "raw-mail-1",
      source: "email",
      importedAt: NOW,
      occurredDate: "2026-12-01",
      amount: -1580,
      description: "カード利用速報",
      payee: "スターバックス",
      accountId: "acc-credit",
      payload: {},
    };
    const rawCsv: RawEvent = {
      id: "raw-csv-1",
      source: "csv",
      externalId: "csv-row-101",
      importedAt: NOW,
      occurredDate: "2026-12-03",
      amount: -1580,
      description: "カード利用確定明細",
      payee: "スターバックス コーヒー 広島駅店",
      accountId: "acc-credit",
      payload: {},
    };

    const rawMap = new Map<string, RawEvent>([
      [rawEmail.id, rawEmail],
      [rawCsv.id, rawCsv],
    ]);

    const txs: Transaction[] = [
      {
        id: "tx-mail",
        date: "2026-12-01",
        type: "expense",
        amount: 1580,
        accountId: "acc-credit",
        payee: "スターバックス",
        description: "カード利用速報",
        rawEventIds: ["raw-mail-1"],
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "tx-csv",
        date: "2026-12-03",
        type: "expense",
        amount: 1580,
        accountId: "acc-credit",
        categoryId: "cat-exp-food",
        payee: "スターバックス コーヒー 広島駅店",
        description: "カード利用確定明細",
        rawEventIds: ["raw-csv-1"],
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    const result = reconcileTransactions(txs, rawMap, { accounts, now: NOW });

    expect(result.duplicatesMergedCount).toBe(1);
    expect(result.transactions.length).toBe(1);
    const merged = result.transactions[0];
    expect(merged?.rawEventIds).toEqual(["raw-mail-1", "raw-csv-1"]);
    expect(merged?.payee).toBe("スターバックス コーヒー 広島駅店");
    expect(merged?.categoryId).toBe("cat-exp-food");
    expect(merged?.reconciliationKind).toBe("duplicate");
  });

  test("金額や店舗が異なる同日決済は誤統合しない", () => {
    const txs: Transaction[] = [
      {
        id: "tx-a",
        date: "2026-12-05",
        type: "expense",
        amount: 500,
        accountId: "acc-credit",
        payee: "コンビニA",
        description: "飲料",
        rawEventIds: ["r-a"],
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "tx-b",
        date: "2026-12-05",
        type: "expense",
        amount: 500,
        accountId: "acc-credit",
        payee: "書店の買い物",
        description: "文庫本",
        rawEventIds: ["r-b"],
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    const result = reconcileTransactions(txs, new Map(), {
      accounts,
      now: NOW,
    });
    expect(result.duplicatesMergedCount).toBe(0);
    expect(result.transactions.length).toBe(2);
  });
});

describe("reconciler: 口座間振替チェーン統合", () => {
  test("銀行口座 → デビットカード → ICOCA チャージの 4 生ログを単一振替へ非破壊統合する", () => {
    const rawEvents: RawEvent[] = [
      {
        id: "r1",
        source: "csv",
        importedAt: NOW,
        occurredDate: "2026-12-04",
        amount: -5000,
        description: "デビット即時引落",
        payee: "デビットカード",
        accountId: "acc-bank",
        payload: {},
      },
      {
        id: "r2",
        source: "api",
        importedAt: NOW,
        occurredDate: "2026-12-04",
        amount: 5000,
        description: "銀行口座入金",
        payee: "メイン銀行",
        accountId: "acc-debit",
        payload: {},
      },
      {
        id: "r3",
        source: "api",
        importedAt: NOW,
        occurredDate: "2026-12-04",
        amount: -5000,
        description: "ICOCA チャージ決済",
        payee: "ICOCA",
        accountId: "acc-debit",
        payload: {},
      },
      {
        id: "r4",
        source: "felica",
        importedAt: NOW,
        occurredDate: "2026-12-04",
        amount: 5000,
        description: "モバイルチャージ",
        payee: "ICOCA チャージ",
        accountId: "acc-icoca",
        payload: {},
      },
    ];

    const preview = previewRawEventImport(rawEvents, [], [], {
      accounts,
      now: NOW,
    });

    expect(preview.acceptedRawEvents.length).toBe(4);
    expect(preview.transactionsToCreate.length).toBe(1);
    const consolidated = preview.transactionsToCreate[0];
    expect(consolidated?.type).toBe("transfer");
    expect(consolidated?.accountId).toBe("acc-bank");
    expect(consolidated?.toAccountId).toBe("acc-icoca");
    expect(consolidated?.amount).toBe(5000);
    expect(consolidated?.rawEventIds).toEqual(["r1", "r2", "r3", "r4"]);
    expect(consolidated?.description).toContain("経由: デビットカード");
    expect(consolidated?.reconciliationKind).toBe("transfer_chain");
  });
});

describe("reconciler: 手動解除 (splitTransaction) と手動再統合 (mergeTransactions)", () => {
  test("統合済み取引を手動分割すると元の RawEvent 単位に戻り、再自動結合されない", () => {
    const raw1: RawEvent = {
      id: "raw-split-1",
      source: "csv",
      importedAt: NOW,
      occurredDate: "2026-12-06",
      amount: -3000,
      description: "ATM出金",
      payee: "銀行ATM",
      accountId: "acc-bank",
      payload: {},
    };
    const raw2: RawEvent = {
      id: "raw-split-2",
      source: "felica",
      importedAt: NOW,
      occurredDate: "2026-12-06",
      amount: 3000,
      description: "ICOCAチャージ",
      payee: "ICOCA",
      accountId: "acc-icoca",
      payload: {},
    };
    const rawMap = new Map<string, RawEvent>([
      [raw1.id, raw1],
      [raw2.id, raw2],
    ]);

    const mergedTx: Transaction = {
      id: "tx-merged",
      date: "2026-12-06",
      type: "transfer",
      amount: 3000,
      accountId: "acc-bank",
      toAccountId: "acc-icoca",
      payee: "ATM出金",
      description: "ICOCAチャージ",
      rawEventIds: [raw1.id, raw2.id],
      reconciliationKind: "transfer_chain",
      createdAt: NOW,
      updatedAt: NOW,
    };

    const splitted = splitTransaction(mergedTx, rawMap, { now: NOW });
    expect(splitted.length).toBe(2);
    expect(splitted[0]?.id).toBe("tx-merged");
    expect(splitted[0]?.type).toBe("expense");
    expect(splitted[0]?.accountId).toBe("acc-bank");
    expect(splitted[0]?.skipAutoReconcile).toBe(true);

    expect(splitted[1]?.type).toBe("income");
    expect(splitted[1]?.accountId).toBe("acc-icoca");
    expect(splitted[1]?.skipAutoReconcile).toBe(true);

    // 直後に自動名寄せを再実行しても、手動解除したものは維持される
    const reRun = reconcileTransactions(splitted, rawMap, {
      accounts,
      now: NOW,
    });
    expect(reRun.transactions.length).toBe(2);
  });

  test("手動再統合 mergeTransactions で通常統合および振替統合ができる", () => {
    const txOut: Transaction = {
      id: "tx-out",
      date: "2026-12-07",
      type: "expense",
      amount: 10_000,
      accountId: "acc-bank",
      payee: "出金",
      description: "銀行出金",
      rawEventIds: ["r-out"],
      createdAt: NOW,
      updatedAt: NOW,
    };
    const txIn: Transaction = {
      id: "tx-in",
      date: "2026-12-07",
      type: "income",
      amount: 10_000,
      accountId: "acc-icoca",
      payee: "入金",
      description: "チャージ",
      rawEventIds: ["r-in"],
      createdAt: NOW,
      updatedAt: NOW,
    };

    const asTransfer = mergeTransactions([txOut, txIn], {
      asTransfer: true,
      now: NOW,
    });
    expect(asTransfer.type).toBe("transfer");
    expect(asTransfer.accountId).toBe("acc-bank");
    expect(asTransfer.toAccountId).toBe("acc-icoca");
    expect(asTransfer.rawEventIds).toEqual(["r-out", "r-in"]);
    expect(asTransfer.reconciliationKind).toBe("manual");

    const asNormal = mergeTransactions(
      [
        { ...txOut, id: "tx-d1", payee: "書店" },
        {
          ...txOut,
          id: "tx-d2",
          payee: "丸善ジュンク堂書店",
          rawEventIds: ["r-d2"],
        },
      ],
      { now: NOW },
    );
    expect(asNormal.type).toBe("expense");
    expect(asNormal.rawEventIds).toEqual(["r-out", "r-d2"]);
    expect(asNormal.payee).toBe("丸善ジュンク堂書店");
  });

  test("既に取り込み済みの externalId は重複インポートから除外される", () => {
    const existingRaw: RawEvent = {
      id: "raw-existing",
      source: "csv",
      externalId: "ext-001",
      importedAt: NOW,
      occurredDate: "2026-12-01",
      amount: -800,
      description: "既存カフェ",
      accountId: "acc-bank",
      payload: {},
    };
    const existingTx: Transaction = {
      id: "tx-existing",
      date: "2026-12-01",
      type: "expense",
      amount: 800,
      accountId: "acc-bank",
      payee: "",
      description: "既存カフェ",
      rawEventIds: ["raw-existing"],
      createdAt: NOW,
      updatedAt: NOW,
    };
    const incoming: RawEvent[] = [
      {
        ...existingRaw,
        id: "raw-dup-attempt",
      },
      {
        id: "raw-new",
        source: "csv",
        externalId: "ext-002",
        importedAt: NOW,
        occurredDate: "2026-12-02",
        amount: -1200,
        description: "新規ランチ",
        accountId: "acc-bank",
        payload: {},
      },
    ];

    const preview = previewRawEventImport(
      incoming,
      [existingTx],
      [existingRaw],
      {
        accounts,
        now: NOW,
      },
    );
    expect(preview.skippedAlreadyImportedCount).toBe(1);
    expect(preview.acceptedRawEvents.length).toBe(1);
    expect(preview.transactionsToCreate.length).toBe(1);
    expect(preview.transactionsToCreate[0]?.amount).toBe(1200);
  });
});

describe("[MK-05] reconciler & csvImporter ロジックバグ 5 件の回帰検証", () => {
  test("① emoney / debit への無関係な入金は明示キーワードが無ければ自動振替へ誤統合しない", () => {
    const txs: Transaction[] = [
      {
        id: "tx-exp",
        date: "2026-12-05",
        type: "expense",
        amount: 2000,
        accountId: "acc-bank",
        payee: "スーパーマーケット",
        description: "食料品購入",
        rawEventIds: ["r-exp"],
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "tx-inc",
        date: "2026-12-05",
        type: "income",
        amount: 2000,
        accountId: "acc-icoca",
        payee: "キャンペーンキャッシュバック",
        description: "特典付与",
        rawEventIds: ["r-inc"],
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    const res = reconcileTransactions(txs, new Map(), { accounts, now: NOW });
    expect(res.transferChainsMergedCount).toBe(0);
    expect(res.transactions.length).toBe(2);
    expect(res.transactions.every((t) => t.type !== "transfer")).toBe(true);
  });

  test("② splitTransaction 後の取引が参照する rawEventIds は再インポート時に二重計上されない", () => {
    const raw1: RawEvent = {
      id: "raw-sp-1",
      source: "csv",
      externalId: "ext-sp-1",
      importedAt: NOW,
      occurredDate: "2026-12-06",
      amount: -3000,
      description: "銀行出金",
      payee: "銀行ATM",
      accountId: "acc-bank",
      payload: {},
    };
    const raw2: RawEvent = {
      id: "raw-sp-2",
      source: "felica",
      externalId: "ext-sp-2",
      importedAt: NOW,
      occurredDate: "2026-12-06",
      amount: 3000,
      description: "ICOCAチャージ",
      payee: "ICOCA",
      accountId: "acc-icoca",
      payload: {},
    };
    const rawMap = new Map<string, RawEvent>([
      [raw1.id, raw1],
      [raw2.id, raw2],
    ]);

    const mergedTx: Transaction = {
      id: "tx-sp-merged",
      date: "2026-12-06",
      type: "transfer",
      amount: 3000,
      accountId: "acc-bank",
      toAccountId: "acc-icoca",
      payee: "銀行ATM",
      description: "ICOCAチャージ",
      rawEventIds: [raw1.id, raw2.id],
      reconciliationKind: "transfer_chain",
      createdAt: NOW,
      updatedAt: NOW,
    };

    const splitted = splitTransaction(mergedTx, rawMap, { now: NOW });

    // 分割後に同じ生ログ（同 ID / 同 externalId）を再インポートしてもスキップされ二重計上されない
    const reimportSameExt: RawEvent[] = [
      { ...raw1, id: "raw-sp-1-reimport" },
      { ...raw2 },
    ];
    const preview = previewRawEventImport(
      reimportSameExt,
      splitted,
      [raw1, raw2],
      { accounts, now: NOW },
    );
    expect(preview.skippedAlreadyImportedCount).toBe(2);
    expect(preview.acceptedRawEvents.length).toBe(0);
    expect(preview.transactionsToCreate.length).toBe(0);

    // 直接 reconcileTransactions に渡されても同一 rawEventId / externalId の重複取引は統合される
    const dupTx = rawEventToTransaction(raw1, {
      transactionId: "tx-dup-attempt",
      now: NOW,
    });
    const reconciled = reconcileTransactions([...splitted, dupTx], rawMap, {
      accounts,
      now: NOW,
    });
    expect(reconciled.transactions.length).toBe(2);
    expect(reconciled.duplicatesMergedCount).toBe(1);
  });

  test("③ 取引が手動削除された後に残った孤立 RawEvent は永久スキップされず再取り込み救済できる", () => {
    const orphanRaw: RawEvent = {
      id: "raw-orphan-1",
      source: "csv",
      externalId: "ext-orphan-001",
      importedAt: NOW,
      occurredDate: "2026-12-02",
      amount: -1500,
      description: "削除後に再取り込みしたいランチ",
      payee: "定食屋",
      accountId: "acc-bank",
      payload: {},
    };

    // 取引一覧が空（手動削除済み）のとき orphan として検出される
    expect(findOrphanRawEvents([orphanRaw], [])).toEqual([orphanRaw]);

    // 同じ externalId の再取り込みが永久スキップされず受け入れられる
    const reimportedRaw: RawEvent = {
      ...orphanRaw,
      id: "raw-orphan-reimported",
    };
    const preview = previewRawEventImport([reimportedRaw], [], [orphanRaw], {
      accounts,
      now: NOW,
    });
    expect(preview.skippedAlreadyImportedCount).toBe(0);
    expect(preview.acceptedRawEvents.length).toBe(1);
    expect(preview.transactionsToCreate.length).toBe(1);
    expect(preview.transactionsToCreate[0]?.amount).toBe(1500);
  });

  test("④ 逆順計上日・逆順配列の多段振替チェーンを取りこぼし・重複なく単一振替へ統合する", () => {
    // 銀行引落 (A -> B) が翌営業日 12-05、デビット→ICOCA (B -> C) が当日 12-04 に計上され、配列順序も逆
    const txs: Transaction[] = [
      {
        id: "tx-hop-bc",
        date: "2026-12-04",
        type: "transfer",
        amount: 5000,
        accountId: "acc-debit",
        toAccountId: "acc-icoca",
        payee: "ICOCA チャージ",
        description: "モバイルチャージ",
        rawEventIds: ["r3", "r4"],
        reconciliationKind: "transfer_chain",
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "tx-hop-ab",
        date: "2026-12-05",
        type: "transfer",
        amount: 5000,
        accountId: "acc-bank",
        toAccountId: "acc-debit",
        payee: "デビットカード",
        description: "銀行即時引落",
        rawEventIds: ["r1", "r2"],
        reconciliationKind: "transfer_chain",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    const res = reconcileTransactions(txs, new Map(), { accounts, now: NOW });
    expect(res.transactions.length).toBe(1);
    expect(res.transferChainsMergedCount).toBe(1);
    const merged = res.transactions[0];
    expect(merged?.accountId).toBe("acc-bank");
    expect(merged?.toAccountId).toBe("acc-icoca");
    expect(merged?.date).toBe("2026-12-04");
    expect(merged?.rawEventIds.length).toBe(4);
    expect(merged?.description).toContain("経由: デビットカード");
  });

  test("⑤ CSV の categoryHint が既存カテゴリ一覧と照合され初期 categoryId へ自動設定される", () => {
    const categories = createDefaultCategories();
    const csv = [
      "日付,金額,内容,カテゴリ",
      "2026-12-07,-1200,スーパー,食費",
      "2026-12-07,-4800,電力会社,光熱",
      "2026-12-07,250000,勤務先,給与",
      "2026-12-07,3000,キャッシュバック,食費",
    ].join("\n");

    const parsed = csvImporter.parse(csv, {
      presetId: "generic",
      accountId: "acc-bank",
      now: NOW,
    });
    const preview = previewRawEventImport(parsed.events, [], [], {
      accounts,
      categories,
      now: NOW,
    });

    expect(preview.transactionsToCreate.length).toBe(4);
    expect(preview.transactionsToCreate[0]?.categoryId).toBe(
      DEFAULT_CATEGORY_IDS.expenseFood,
    );
    expect(preview.transactionsToCreate[1]?.categoryId).toBe(
      DEFAULT_CATEGORY_IDS.expenseUtility,
    );
    expect(preview.transactionsToCreate[2]?.categoryId).toBe(
      DEFAULT_CATEGORY_IDS.incomeSalary,
    );
    // 収入取引に対して支出カテゴリ「食費」が誤マッチしないこと
    expect(preview.transactionsToCreate[3]?.categoryId).toBeUndefined();
  });
});
