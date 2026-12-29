import { describe, expect, test } from "bun:test";
import {
  calculateAllAccountBalances,
  calculateMonthlySummary,
} from "../src/core/balance.ts";
import {
  createDefaultAccountCategories,
  createDefaultCategories,
} from "../src/core/db.ts";
import { csvImporter } from "../src/core/importerCsv.ts";
import {
  mergeTransactions,
  previewRawEventImport,
  reconcileTransactions,
  splitTransaction,
} from "../src/core/reconciler.ts";
import {
  filterViaAccountsForDisplay,
  findOrphanRawEvents,
  rawEventToTransaction,
} from "../src/core/reconcilerMatching.ts";
import {
  collectActiveImportedRawEventKeys,
  isRawEventAlreadyImported,
} from "../src/core/reconcilerModel.ts";
import type { Account, RawEvent, Transaction } from "../src/core/types.ts";
import {
  DEFAULT_ACCOUNT_CATEGORY_IDS,
  DEFAULT_CATEGORY_IDS,
} from "../src/core/types.ts";

const NOW = "2026-12-07T09:00:00.000Z";
const accountCategories = createDefaultAccountCategories();

const accounts: Account[] = [
  {
    id: "acc-bank",
    name: "メイン銀行",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
    linkBehavior: "none",
    initialBalance: 200_000,
    sortOrder: 0,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "acc-debit",
    name: "デビットカード",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.passthrough,
    initialBalance: 0,
    sortOrder: 1,
    archived: false,
    linkedAccountId: "acc-bank",
    linkBehavior: "merge_detail",
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "acc-icoca",
    name: "ICOCA",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.emoney,
    linkBehavior: "none",
    initialBalance: 1_000,
    sortOrder: 2,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "acc-credit",
    name: "クレジットカード",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.credit,
    linkBehavior: "none",
    initialBalance: 0,
    sortOrder: 3,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "acc-amazon",
    name: "Amazon.co.jp",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.passthrough,
    initialBalance: 0,
    sortOrder: 4,
    archived: false,
    linkedAccountId: "acc-debit",
    linkBehavior: "merge_detail",
    createdAt: NOW,
    updatedAt: NOW,
  },
];

describe("reconciler: 重複明細名寄せ", () => {
  test("速報メールと確定 CSV の同一決済明細を非破壊で 1 件へ名寄せする", () => {
    const rawEmail: RawEvent = {
      id: "raw-mail-1",
      source: "email",
      externalId: null,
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
        externalId: null,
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
        externalId: null,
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
        externalId: null,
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
        externalId: null,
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
      accountCategories,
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
      externalId: null,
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
      externalId: null,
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

    const res = reconcileTransactions(txs, new Map(), {
      accounts,
      accountCategories,
      now: NOW,
    });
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

    const res = reconcileTransactions(txs, new Map(), {
      accounts,
      accountCategories,
      now: NOW,
    });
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
      "2026-12-07,-4800,電力会社,水道・光熱・通信",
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

function makeMfEvent(
  id: string,
  params: {
    date: string;
    amount: number;
    accountId: string | null;
    payee: string;
    isTransfer?: boolean;
    isCalculationTarget?: boolean;
    accountNameHint?: string;
    categoryHint?: string;
    externalId?: string | null;
    source?: RawEvent["source"];
  },
): RawEvent {
  return {
    id,
    source: params.source ?? "moneyforward-csv",
    externalId:
      params.externalId === undefined ? `MF-${id}` : params.externalId,
    importedAt: NOW,
    occurredDate: params.date,
    amount: params.amount,
    description: "",
    payee: params.payee,
    accountId: params.accountId,
    payload: {
      isTransfer: params.isTransfer ?? false,
      isTransferHint: params.isTransfer ?? false,
      isCalculationTarget: params.isCalculationTarget ?? !params.isTransfer,
      accountNameHint: params.accountNameHint,
      categoryHint: params.categoryHint,
      majorCategory: params.categoryHint,
    },
  };
}

describe("Task C: 振替・デビット連鎖 4 パターン自動統合と 1 対 1 消費", () => {
  test("パターン 1: 通常の口座間振替ペア（同日同額 2 組）を二重マッチせず 2 件の振替へ統合する", () => {
    const events: RawEvent[] = [
      makeMfEvent("p1-out-1", {
        date: "2026-12-10",
        amount: -10_000,
        accountId: "acc-bank",
        payee: "振替出金1",
        isTransfer: true,
      }),
      makeMfEvent("p1-in-1", {
        date: "2026-12-10",
        amount: 10_000,
        accountId: "acc-icoca",
        payee: "振替入金1",
        isTransfer: true,
      }),
      makeMfEvent("p1-out-2", {
        date: "2026-12-10",
        amount: -10_000,
        accountId: "acc-bank",
        payee: "振替出金2",
        isTransfer: true,
      }),
      makeMfEvent("p1-in-2", {
        date: "2026-12-10",
        amount: 10_000,
        accountId: "acc-icoca",
        payee: "振替入金2",
        isTransfer: true,
      }),
    ];

    const preview = previewRawEventImport(events, [], [], {
      accounts,
      now: NOW,
    });
    expect(preview.transactionsToCreate).toHaveLength(2);
    for (const tx of preview.transactionsToCreate) {
      expect(tx.type).toBe("transfer");
      expect(tx.accountId).toBe("acc-bank");
      expect(tx.toAccountId).toBe("acc-icoca");
      expect(tx.amount).toBe(10_000);
      expect(tx.rawEventIds).toHaveLength(2);
    }
    const summary = calculateMonthlySummary(
      preview.transactionsToCreate,
      "2026-12",
    );
    expect(summary.expenseTotal).toBe(0);
    expect(summary.incomeTotal).toBe(0);
  });

  test("パターン 2: デビット・Amazon 3 段マイナス連鎖を実支出 1 件へ統合し、同日同額 2 決済を 1 対 1 消費する", () => {
    const categories = createDefaultCategories();
    const events: RawEvent[] = [
      // 決済 A: 銀行[-2000, 振替=1] -> デビット[-2000, 振替=1] -> Amazon[-2000, 振替=0]
      makeMfEvent("p2-bank-a", {
        date: "2026-12-11",
        amount: -2000,
        accountId: "acc-bank",
        payee: "デビット引落",
        isTransfer: true,
      }),
      makeMfEvent("p2-debit-a", {
        date: "2026-12-11",
        amount: -2000,
        accountId: "acc-debit",
        payee: "Amazon.co.jp",
        isTransfer: true,
      }),
      makeMfEvent("p2-amazon-a", {
        date: "2026-12-11",
        amount: -2000,
        accountId: "acc-amazon",
        payee: "USBケーブル",
        isTransfer: false,
        isCalculationTarget: true,
        accountNameHint: "Amazon.co.jp",
        categoryHint: "日用品",
      }),
      // 同日同額の別決済 B: デビット[-2000, 振替=1] -> 実支出[-2000, 振替=0]
      makeMfEvent("p2-debit-b", {
        date: "2026-12-11",
        amount: -2000,
        accountId: "acc-debit",
        payee: "コンビニ利用",
        isTransfer: true,
      }),
      makeMfEvent("p2-shop-b", {
        date: "2026-12-11",
        amount: -2000,
        accountId: "acc-amazon",
        payee: "ドラッグストア",
        isTransfer: false,
        isCalculationTarget: true,
        categoryHint: "食費",
      }),
    ];

    const preview = previewRawEventImport(events, [], [], {
      accounts,
      accountCategories,
      categories,
      now: NOW,
    });

    expect(preview.transactionsToCreate).toHaveLength(2);
    const usbTx = preview.transactionsToCreate.find(
      (t) => t.payee === "USBケーブル",
    );
    const drugTx = preview.transactionsToCreate.find(
      (t) => t.payee === "ドラッグストア",
    );
    expect(usbTx).toBeDefined();
    expect(usbTx?.type).toBe("expense");
    expect(usbTx?.amount).toBe(2000);
    expect(usbTx?.accountId).toBe("acc-bank");
    expect(usbTx?.rawEventIds).toHaveLength(3);
    expect(usbTx?.reconciliationKind).toBe("transfer_chain");
    expect(usbTx?.reconciliationMeta?.pattern).toBe("debit_chain");
    // 主口座（メイン銀行）は経由口座から重複除外され、実質的な経由口座のみ残る
    expect(usbTx?.reconciliationMeta?.viaAccounts).not.toContain("メイン銀行");
    expect(usbTx?.reconciliationMeta?.viaAccounts).toContain("デビットカード");

    expect(drugTx).toBeDefined();
    expect(drugTx?.type).toBe("expense");
    expect(drugTx?.rawEventIds).toHaveLength(2);
  });

  test("パターン 3: 銀行[-X,振替=1] + デビット[-X,振替=1] + ICOCA[+X,振替=1] の 3 段チャージを 1 件の振替へ統合する", () => {
    const events: RawEvent[] = [
      makeMfEvent("p3-bank", {
        date: "2026-12-12",
        amount: -3000,
        accountId: "acc-bank",
        payee: "デビット引落",
        isTransfer: true,
      }),
      makeMfEvent("p3-debit", {
        date: "2026-12-12",
        amount: -3000,
        accountId: "acc-debit",
        payee: "モバイルICOCAチャージ",
        isTransfer: true,
      }),
      makeMfEvent("p3-icoca", {
        date: "2026-12-12",
        amount: 3000,
        accountId: "acc-icoca",
        payee: "チャージ入金",
        isTransfer: true,
      }),
    ];

    const preview = previewRawEventImport(events, [], [], {
      accounts,
      accountCategories,
      now: NOW,
    });
    expect(preview.transactionsToCreate).toHaveLength(1);
    const tx = preview.transactionsToCreate[0]!;
    expect(tx.type).toBe("transfer");
    expect(tx.accountId).toBe("acc-bank");
    expect(tx.toAccountId).toBe("acc-icoca");
    expect(tx.amount).toBe(3000);
    expect(tx.rawEventIds).toHaveLength(3);
    expect(tx.reconciliationMeta?.pattern).toBe("transfer_multi_hop");
    expect(tx.reconciliationMeta?.viaAccounts).toContain("デビットカード");
  });

  test("パターン 4: 相手不在の単独振替と計算対象外明細は収支集計から除外される", () => {
    const events: RawEvent[] = [
      // 単独振替（出金側のみ）
      makeMfEvent("p4-solo-out", {
        date: "2026-12-13",
        amount: -5000,
        accountId: "acc-bank",
        payee: "証券口座へ振替",
        isTransfer: true,
      }),
      // 単独振替（入金側のみ）
      makeMfEvent("p4-solo-in", {
        date: "2026-12-13",
        amount: 4000,
        accountId: "acc-icoca",
        payee: "外部チャージ",
        isTransfer: true,
      }),
      // 振替=0 かつ 計算対象=0
      makeMfEvent("p4-excluded", {
        date: "2026-12-13",
        amount: -1200,
        accountId: "acc-bank",
        payee: "集計対象外メモ",
        isTransfer: false,
        isCalculationTarget: false,
      }),
      // 通常の支出
      makeMfEvent("p4-normal", {
        date: "2026-12-13",
        amount: -800,
        accountId: "acc-bank",
        payee: "通常ランチ",
        isTransfer: false,
        isCalculationTarget: true,
      }),
    ];

    const preview = previewRawEventImport(events, [], [], {
      accounts,
      now: NOW,
    });
    expect(preview.transactionsToCreate).toHaveLength(4);

    const soloOut = preview.transactionsToCreate.find(
      (t) => t.payee === "証券口座へ振替",
    );
    const soloIn = preview.transactionsToCreate.find(
      (t) => t.payee === "外部チャージ",
    );
    const excluded = preview.transactionsToCreate.find(
      (t) => t.payee === "集計対象外メモ",
    );

    expect(soloOut?.type).toBe("transfer");
    expect(soloOut?.accountId).toBe("acc-bank");
    expect(soloOut?.toAccountId ?? null).toBeNull();
    expect(soloOut?.reconciliationMeta?.pattern).toBe("single_transfer");

    expect(soloIn?.type).toBe("transfer");
    expect(soloIn?.accountId).toBeNull();
    expect(soloIn?.toAccountId).toBe("acc-icoca");

    expect(excluded?.type).toBe("expense");
    expect(excluded?.excludeFromSummary).toBe(true);

    // 月次収支は通常ランチ 800 円のみ計上される
    const summary = calculateMonthlySummary(
      preview.transactionsToCreate,
      "2026-12",
    );
    expect(summary.expenseTotal).toBe(800);
    expect(summary.incomeTotal).toBe(0);

    // ICOCA 残高は初期 1,000 + 片側入金 4,000 = 5,000 に正しく反映される
    const balances = calculateAllAccountBalances(
      accounts,
      preview.transactionsToCreate,
      accountCategories,
    );
    const icocaBal = balances.find((b) => b.accountId === "acc-icoca");
    expect(icocaBal?.currentBalance).toBe(5000);
  });
});

describe("Task E: 複合キー [source+externalId] 重複排除と異なるソース間の非衝突", () => {
  test("異なる source なら同一 externalId でも衝突せず、同一 source+externalId は重複スキップされ既存手動編集を壊さない", () => {
    const existingRaw = makeMfEvent("e-1", {
      date: "2026-12-14",
      amount: -1500,
      accountId: "acc-bank",
      payee: "書店",
      externalId: "SHARED-ID-001",
      source: "moneyforward-csv",
    });
    const existingTx: Transaction = {
      id: "tx-user-edited",
      date: "2026-12-14",
      type: "expense",
      amount: 1500,
      accountId: "acc-bank",
      categoryId: DEFAULT_CATEGORY_IDS.expenseFood,
      payee: "ユーザー編集済み店名",
      description: "手動メモ",
      rawEventIds: [existingRaw.id],
      userEdited: true,
      createdAt: NOW,
      updatedAt: NOW,
    };

    const incoming: RawEvent[] = [
      // 同一 source + externalId -> スキップされるべき
      makeMfEvent("e-1-reimport", {
        date: "2026-12-14",
        amount: -1500,
        accountId: "acc-bank",
        payee: "書店",
        externalId: "SHARED-ID-001",
        source: "moneyforward-csv",
      }),
      // 異なる source で同一 externalId -> 衝突せず新規取り込みされるべき
      makeMfEvent("e-2-other-source", {
        date: "2026-12-14",
        amount: -900,
        accountId: "acc-icoca",
        payee: "別ソース明細",
        externalId: "SHARED-ID-001",
        source: "octopus",
      }),
    ];

    const preview = previewRawEventImport(
      incoming,
      [existingTx],
      [existingRaw],
      { accounts, now: NOW },
    );

    expect(preview.skippedAlreadyImportedCount).toBe(1);
    expect(preview.acceptedRawEvents).toHaveLength(1);
    expect(preview.acceptedRawEvents[0]!.source).toBe("octopus");
    expect(preview.transactionsToUpdate).toHaveLength(0);
    expect(preview.transactionsToCreate).toHaveLength(1);
  });
});

describe("Task F: 通過枠（Amazon 等）割引・ポイント・ギフト券の 3 段階事前相殺", () => {
  test("Step 1: 実請求額アンカー逆算一致（複数商品 + 複数割引 + 3日後デビット請求）で商品へ正確に相殺＆請求統合する", () => {
    const events: RawEvent[] = [
      makeMfEvent("amz-item-1", {
        date: "2026-12-15",
        amount: -3000,
        accountId: "acc-amazon",
        payee: "イヤホン",
        accountNameHint: "Amazon.co.jp",
      }),
      makeMfEvent("amz-item-2", {
        date: "2026-12-15",
        amount: -1500,
        accountId: "acc-amazon",
        payee: "保護フィルム",
        accountNameHint: "Amazon.co.jp",
      }),
      makeMfEvent("amz-disc-1", {
        date: "2026-12-15",
        amount: 300,
        accountId: "acc-amazon",
        payee: "ポイント利用",
        accountNameHint: "Amazon.co.jp",
      }),
      makeMfEvent("amz-disc-2", {
        date: "2026-12-15",
        amount: 200,
        accountId: "acc-amazon",
        payee: "Amazonギフト券",
        accountNameHint: "Amazon.co.jp",
      }),
      // 3 日後に 3000 - (300 + 200) = 2500 円のデビット請求（振替=1）が確定
      makeMfEvent("amz-charge", {
        date: "2026-12-18",
        amount: -2500,
        accountId: "acc-debit",
        payee: "AMAZON.CO.JP",
        isTransfer: true,
      }),
    ];

    const preview = previewRawEventImport(events, [], [], {
      accounts,
      accountCategories,
      now: NOW,
    });

    // プラスの割引行とデビット請求行が吸収され、商品 2 件だけになる
    expect(preview.transactionsToCreate).toHaveLength(2);
    const earphone = preview.transactionsToCreate.find(
      (t) => t.payee === "イヤホン",
    );
    const film = preview.transactionsToCreate.find(
      (t) => t.payee === "保護フィルム",
    );
    expect(earphone?.amount).toBe(2500);
    expect(earphone?.reconciliationMeta?.pattern).toBe("amazon_discount");
    expect(earphone?.reconciliationMeta?.discountAmount).toBe(500);
    expect(earphone?.reconciliationMeta?.originalAmount).toBe(3000);
    expect(earphone?.accountId).toBe("acc-debit");
    expect(earphone?.rawEventIds).toContain("amz-charge");

    expect(film?.amount).toBe(1500);
  });

  test("Step 2: 同日単一商品の全額ポイント払い（0円）と定期おトク便 10% 割引（±1円許容）を相殺する", () => {
    // ケース A: 全額ポイント払いで 0 円になっても購入記録として残す
    const fullPointEvents: RawEvent[] = [
      makeMfEvent("amz-fp-item", {
        date: "2026-12-16",
        amount: -1200,
        accountId: "acc-amazon",
        payee: "単行本",
        accountNameHint: "Amazon.co.jp",
      }),
      makeMfEvent("amz-fp-disc", {
        date: "2026-12-16",
        amount: 1200,
        accountId: "acc-amazon",
        payee: "ポイント利用",
        accountNameHint: "Amazon.co.jp",
      }),
    ];
    const fpPreview = previewRawEventImport(fullPointEvents, [], [], {
      accounts,
      accountCategories,
      now: NOW,
    });
    expect(fpPreview.transactionsToCreate).toHaveLength(1);
    expect(fpPreview.transactionsToCreate[0]!.amount).toBe(0);
    expect(fpPreview.transactionsToCreate[0]!.type).toBe("expense");
    expect(fpPreview.transactionsToCreate[0]!.reconciliationMeta?.pattern).toBe(
      "amazon_discount",
    );

    // ケース B: 定期おトク便 10% 割引（1980円の10%=198円、端数±1円=199円でも一致）
    const subEvents: RawEvent[] = [
      makeMfEvent("amz-sub-1", {
        date: "2026-12-17",
        amount: -1980,
        accountId: "acc-amazon",
        payee: "洗剤（定期おトク便）",
        accountNameHint: "Amazon.co.jp",
      }),
      makeMfEvent("amz-sub-2", {
        date: "2026-12-17",
        amount: -5000,
        accountId: "acc-amazon",
        payee: "通常商品",
        accountNameHint: "Amazon.co.jp",
      }),
      makeMfEvent("amz-sub-disc", {
        date: "2026-12-17",
        amount: 199,
        accountId: "acc-amazon",
        payee: "定期おトク便割引",
        accountNameHint: "Amazon.co.jp",
      }),
    ];
    const subPreview = previewRawEventImport(subEvents, [], [], {
      accounts,
      accountCategories,
      now: NOW,
    });
    expect(subPreview.transactionsToCreate).toHaveLength(2);
    const detergent = subPreview.transactionsToCreate.find(
      (t) => t.payee === "洗剤（定期おトク便）",
    );
    const normalItem = subPreview.transactionsToCreate.find(
      (t) => t.payee === "通常商品",
    );
    expect(detergent?.amount).toBe(1781);
    expect(normalItem?.amount).toBe(5000);
  });

  test("Step 3: 請求アンカーや率一致がない場合は同日の残額最大商品から順に差し引く", () => {
    const events: RawEvent[] = [
      makeMfEvent("amz-fb-1", {
        date: "2026-12-19",
        amount: -1000,
        accountId: "acc-amazon",
        payee: "小物A",
        accountNameHint: "Amazon.co.jp",
      }),
      makeMfEvent("amz-fb-2", {
        date: "2026-12-19",
        amount: -4000,
        accountId: "acc-amazon",
        payee: "大物B",
        accountNameHint: "Amazon.co.jp",
      }),
      makeMfEvent("amz-fb-disc", {
        date: "2026-12-19",
        amount: 333,
        accountId: "acc-amazon",
        payee: "キャンペーン割引",
        accountNameHint: "Amazon.co.jp",
      }),
    ];

    const preview = previewRawEventImport(events, [], [], {
      accounts,
      accountCategories,
      now: NOW,
    });
    expect(preview.transactionsToCreate).toHaveLength(2);
    const big = preview.transactionsToCreate.find((t) => t.payee === "大物B");
    const small = preview.transactionsToCreate.find((t) => t.payee === "小物A");
    expect(big?.amount).toBe(3667);
    expect(small?.amount).toBe(1000);
  });

  test("filterViaAccountsForDisplay は主口座と同名・重複・口座なしを除外して簡潔に返す", () => {
    expect(
      filterViaAccountsForDisplay("もみじ銀行", [
        "もみじ銀行",
        "もみじ銀行JCBデビット",
        "もみじ銀行JCBデビット",
        "口座なし",
      ]),
    ).toEqual(["もみじ銀行JCBデビット"]);
  });
});

describe("残高保存・誤重複マージ防止・再取り込み防止・2,000件性能の回帰検証", () => {
  const walletAccount: Account = {
    id: "acc-wallet",
    name: "現金財布",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
    linkBehavior: "none",
    initialBalance: 10_000,
    sortOrder: 5,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const allAccounts: Account[] = [...accounts, walletAccount];

  function makeMfCsvEvent(
    id: string,
    externalId: string,
    opts: {
      date: string;
      amount: number;
      accountId: string | null;
      payee: string;
      isTransfer?: boolean;
      accountNameHint?: string;
    },
  ): RawEvent {
    return {
      id,
      source: "moneyforward-csv",
      externalId,
      occurredDate: opts.date,
      amount: opts.amount,
      payee: opts.payee,
      description: "",
      accountId: opts.accountId,
      payload: {
        isTransfer: opts.isTransfer ?? false,
        isCalculationTarget: true,
        accountNameHint: opts.accountNameHint,
      },
      importedAt: NOW,
    };
  }

  test("同一ソースかつ異なる非空 externalId の往復バス・連日コンビニは絶対に重複マージしない", () => {
    const events: RawEvent[] = [
      makeMfCsvEvent("bus-1", "mf-bus-001", {
        date: "2026-12-10",
        amount: -110,
        accountId: "acc-icoca",
        payee: "広電バス",
      }),
      makeMfCsvEvent("bus-2", "mf-bus-002", {
        date: "2026-12-10",
        amount: -110,
        accountId: "acc-icoca",
        payee: "広電バス",
      }),
      makeMfCsvEvent("cvs-1", "mf-cvs-001", {
        date: "2026-12-10",
        amount: -500,
        accountId: "acc-icoca",
        payee: "セブンイレブン",
      }),
      makeMfCsvEvent("cvs-2", "mf-cvs-002", {
        date: "2026-12-11",
        amount: -500,
        accountId: "acc-icoca",
        payee: "セブンイレブン",
      }),
    ];

    const preview = previewRawEventImport(events, [], [], {
      accounts: allAccounts,
      now: NOW,
    });

    expect(preview.duplicatesMergedCount).toBe(0);
    expect(preview.transactionsToCreate).toHaveLength(4);
  });

  test("残高保存: 往復バス・ATM引出＋同日同額財布支出・デビット3段連鎖を混在させても全口座残高が1円も狂わない", () => {
    const events: RawEvent[] = [
      // 1. 同日往復バス（ICOCA -110円 × 2）
      makeMfCsvEvent("bal-bus-1", "mf-bal-bus-1", {
        date: "2026-12-12",
        amount: -110,
        accountId: "acc-icoca",
        payee: "路線バス",
      }),
      makeMfCsvEvent("bal-bus-2", "mf-bal-bus-2", {
        date: "2026-12-12",
        amount: -110,
        accountId: "acc-icoca",
        payee: "路線バス",
      }),
      // 2. ATM 引き出し（銀行 -16,000 [振替=1] + 財布 +16,000 [振替=1]）
      makeMfCsvEvent("bal-atm-out", "mf-bal-atm-out", {
        date: "2026-12-12",
        amount: -16_000,
        accountId: "acc-bank",
        payee: "ATM出金",
        isTransfer: true,
        accountNameHint: "メイン銀行",
      }),
      makeMfCsvEvent("bal-atm-in", "mf-bal-atm-in", {
        date: "2026-12-12",
        amount: 16_000,
        accountId: "acc-wallet",
        payee: "ATM入金",
        isTransfer: true,
        accountNameHint: "現金財布",
      }),
      // 3. 同日の財布通常支出（財布 -16,000 [振替=0]）— ATM出金を横取りしてはならない
      makeMfCsvEvent("bal-wallet-exp", "mf-bal-wallet-exp", {
        date: "2026-12-12",
        amount: -16_000,
        accountId: "acc-wallet",
        payee: "家電量販店",
        isTransfer: false,
        accountNameHint: "現金財布",
      }),
      // 4. Amazon デビット3段決済（Amazon -2,500 [振替=0] + デビット -2,500 [振替=1] + 銀行 -2,500 [振替=1]）
      makeMfCsvEvent("bal-amz-exp", "mf-bal-amz-exp", {
        date: "2026-12-12",
        amount: -2_500,
        accountId: "acc-amazon",
        payee: "USBハブ",
        isTransfer: false,
        accountNameHint: "Amazon.co.jp",
      }),
      makeMfCsvEvent("bal-amz-debit", "mf-bal-amz-debit", {
        date: "2026-12-12",
        amount: -2_500,
        accountId: "acc-debit",
        payee: "AMAZON.CO.JP",
        isTransfer: true,
        accountNameHint: "デビットカード",
      }),
      makeMfCsvEvent("bal-amz-bank", "mf-bal-amz-bank", {
        date: "2026-12-12",
        amount: -2_500,
        accountId: "acc-bank",
        payee: "JCBデビット利用",
        isTransfer: true,
        accountNameHint: "メイン銀行",
      }),
    ];

    const preview = previewRawEventImport(events, [], [], {
      accounts: allAccounts,
      accountCategories,
      now: NOW,
    });

    const txs = preview.transactionsToCreate;
    // バス2件 + ATM振替1件 + 財布支出1件 + Amazonデビット支出1件 = 計5件
    expect(txs).toHaveLength(5);

    const atmTransfer = txs.find(
      (t) => t.type === "transfer" && t.amount === 16_000,
    );
    expect(atmTransfer?.accountId).toBe("acc-bank");
    expect(atmTransfer?.toAccountId).toBe("acc-wallet");

    const walletExp = txs.find((t) => t.payee === "家電量販店");
    expect(walletExp?.type).toBe("expense");
    expect(walletExp?.accountId).toBe("acc-wallet");
    expect(walletExp?.rawEventIds).toEqual(["bal-wallet-exp"]);

    const amzExp = txs.find((t) => t.payee === "USBハブ");
    expect(amzExp?.type).toBe("expense");
    expect(amzExp?.accountId).toBe("acc-bank");
    expect(amzExp?.rawEventIds).toHaveLength(3);

    // 口座残高の厳密検証（銀行: 200,000 - 16,000 - 2,500 = 181,500 / 財布: 10,000 + 16,000 - 16,000 = 10,000 / ICOCA: 1,000 - 220 = 780 / デビット: 0）
    const balances = calculateAllAccountBalances(
      allAccounts,
      txs,
      accountCategories,
    );
    const byId = new Map(balances.map((b) => [b.accountId, b.currentBalance]));
    expect(byId.get("acc-bank")).toBe(181_500);
    expect(byId.get("acc-wallet")).toBe(10_000);
    expect(byId.get("acc-icoca")).toBe(780);
    expect(byId.get("acc-debit")).toBe(0);
  });

  test("完全一致データの再取り込み時は空差分を即座に返し、既存取引を変更・削除しない", () => {
    const initialEvents: RawEvent[] = [
      makeMfCsvEvent("dup-raw-1", "mf-ext-100", {
        date: "2026-12-01",
        amount: -1_200,
        accountId: "acc-bank",
        payee: "スーパーA",
      }),
      makeMfCsvEvent("dup-raw-2", "mf-ext-101", {
        date: "2026-12-02",
        amount: -3_000,
        accountId: "acc-icoca",
        payee: "書店B",
      }),
    ];

    const first = previewRawEventImport(initialEvents, [], [], {
      accounts: allAccounts,
      now: NOW,
    });
    expect(first.transactionsToCreate).toHaveLength(2);

    // 同じ externalId を持つ新しい RawEvent 群を再投入
    const reimportedEvents: RawEvent[] = [
      makeMfCsvEvent("dup-raw-1-re", "mf-ext-100", {
        date: "2026-12-01",
        amount: -1_200,
        accountId: "acc-bank",
        payee: "スーパーA",
      }),
      makeMfCsvEvent("dup-raw-2-re", "mf-ext-101", {
        date: "2026-12-02",
        amount: -3_000,
        accountId: "acc-icoca",
        payee: "書店B",
      }),
    ];

    const activeKeys = collectActiveImportedRawEventKeys(
      first.transactionsToCreate,
      initialEvents,
    );
    expect(isRawEventAlreadyImported(reimportedEvents[0]!, activeKeys)).toBe(
      true,
    );
    expect(isRawEventAlreadyImported(reimportedEvents[1]!, activeKeys)).toBe(
      true,
    );

    const second = previewRawEventImport(
      reimportedEvents,
      first.transactionsToCreate,
      initialEvents,
      {
        accounts: allAccounts,
        now: "2026-12-08T00:00:00.000Z",
      },
    );

    expect(second.acceptedRawEvents).toHaveLength(0);
    expect(second.transactionsToCreate).toHaveLength(0);
    expect(second.transactionsToUpdate).toHaveLength(0);
    expect(second.transactionIdsToRemove).toHaveLength(0);
    expect(second.skippedAlreadyImportedCount).toBe(2);
  });

  test("2,000 件規模のダミー CSV に対する previewRawEventImport が 200ms 未満で完了する", () => {
    const bulkEvents: RawEvent[] = [];
    const baseMs = Date.parse("2026-01-01T00:00:00Z");

    for (let i = 0; i < 1000; i++) {
      const dateStr = new Date(baseMs + (i % 360) * 86_400_000)
        .toISOString()
        .slice(0, 10);
      // 通常支出（一部同額・同日含む）
      bulkEvents.push(
        makeMfCsvEvent(`perf-exp-${i}`, `mf-perf-exp-${i}`, {
          date: dateStr,
          amount: -(100 + (i % 150) * 10),
          accountId: i % 2 === 0 ? "acc-icoca" : "acc-wallet",
          payee: `店舗${i % 40}`,
        }),
      );
    }

    // 500 ペア（1,000 件）の振替ペアを追加し合計 2,000 件にする
    for (let i = 0; i < 500; i++) {
      const dateStr = new Date(baseMs + (i % 360) * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const amt = 1_000 + (i % 80) * 500;
      bulkEvents.push(
        makeMfCsvEvent(`perf-tr-out-${i}`, `mf-perf-tr-out-${i}`, {
          date: dateStr,
          amount: -amt,
          accountId: "acc-bank",
          payee: "口座振替出金",
          isTransfer: true,
          accountNameHint: "メイン銀行",
        }),
      );
      bulkEvents.push(
        makeMfCsvEvent(`perf-tr-in-${i}`, `mf-perf-tr-in-${i}`, {
          date: dateStr,
          amount: amt,
          accountId: "acc-wallet",
          payee: "口座振替入金",
          isTransfer: true,
          accountNameHint: "現金財布",
        }),
      );
    }

    expect(bulkEvents).toHaveLength(2_000);

    const startedAt = performance.now();
    const preview = previewRawEventImport(bulkEvents, [], [], {
      accounts: allAccounts,
      now: NOW,
    });
    const elapsedMs = performance.now() - startedAt;

    expect(preview.acceptedRawEvents).toHaveLength(2_000);
    expect(preview.transactionsToCreate).toHaveLength(1_500);
    expect(elapsedMs).toBeLessThan(200);
  });

  test("宣言的連動ルール (linkBehavior: 'auto_transfer') によりキーワード無しでも連動先口座間が自動振替統合される", () => {
    const linkedSavings: Account = {
      id: "acc-savings-linked",
      name: "積立専用口座",
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.lockedSavings,
      initialBalance: 50_000,
      sortOrder: 6,
      archived: false,
      linkedAccountId: "acc-bank",
      linkBehavior: "auto_transfer",
      createdAt: NOW,
      updatedAt: NOW,
    };
    const testAccounts: Account[] = [...allAccounts, linkedSavings];
    const events: RawEvent[] = [
      makeMfCsvEvent("auto-tr-out", "mf-auto-tr-out", {
        date: "2026-12-20",
        amount: -30_000,
        accountId: "acc-bank",
        payee: "定額積立",
        isTransfer: false,
      }),
      makeMfCsvEvent("auto-tr-in", "mf-auto-tr-in", {
        date: "2026-12-20",
        amount: 30_000,
        accountId: "acc-savings-linked",
        payee: "毎月積立",
        isTransfer: false,
      }),
    ];

    const preview = previewRawEventImport(events, [], [], {
      accounts: testAccounts,
      accountCategories,
      now: NOW,
    });
    expect(preview.transactionsToCreate).toHaveLength(1);
    const merged = preview.transactionsToCreate[0];
    expect(merged?.type).toBe("transfer");
    expect(merged?.accountId).toBe("acc-bank");
    expect(merged?.toAccountId).toBe("acc-savings-linked");
    expect(merged?.amount).toBe(30_000);
  });
});
