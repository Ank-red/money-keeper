import { describe, expect, test } from "bun:test";
import {
  ANKRED_E2EE_SUMMARY_SCHEMA,
  ANKRED_MAX_SUMMARY_BUDGETS,
  ANKRED_MAX_SUMMARY_RECURRING_ITEMS,
  ANKRED_PASSKEY_DEFAULT_RP_ID,
  ANKRED_PBKDF2_DEFAULT_ITERATIONS,
  buildMoneyKeeperSummaryPayload,
  decryptSummaryWithPassphrase,
  decryptSummaryWithPrfSecret,
  encryptMoneyKeeperSummaryEnvelope,
  generatePasskeyPrfSalt,
  MONEY_KEEPER_SUMMARY_PAYLOAD_SCHEMA,
  parseAndValidateSummaryEnvelope,
  resolvePasskeyRpId,
} from "../src/core/passkeySummaryBridge";
import { bytesToBase64 } from "../src/core/pinLock";
import {
  type Account,
  type Budget,
  type Category,
  DEFAULT_ACCOUNT_CATEGORY_IDS,
  type Transaction,
} from "../src/core/types";

const NOW = "2026-12-08T01:00:00.000Z";

const sampleAccounts: Account[] = [
  {
    id: "acc-cash",
    name: "現金",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
    initialBalance: 20_000,
    linkedAccountId: null,
    linkBehavior: "none",
    sortOrder: 0,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "acc-bank",
    name: "メイン銀行",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
    initialBalance: 300_000,
    linkedAccountId: null,
    linkBehavior: "none",
    sortOrder: 1,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "acc-archived",
    name: "解約済み銀行",
    categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
    initialBalance: 999_999,
    linkedAccountId: null,
    linkBehavior: "none",
    sortOrder: 2,
    archived: true,
    createdAt: NOW,
    updatedAt: NOW,
  },
];

const sampleCategories: Category[] = [
  {
    id: "cat-housing",
    name: "住居",
    kind: "expense",
    color: "#a1887f",
    icon: "home",
    sortOrder: 0,
    archived: false,
  },
  {
    id: "cat-utility",
    name: "水道・光熱・通信",
    kind: "expense",
    color: "#4db6ac",
    icon: "bolt",
    sortOrder: 1,
    archived: false,
  },
  {
    id: "cat-food",
    name: "食費",
    kind: "expense",
    color: "#e57373",
    icon: "restaurant",
    sortOrder: 2,
    archived: false,
  },
  {
    id: "cat-salary",
    name: "給与",
    kind: "income",
    color: "#4caf50",
    icon: "work",
    sortOrder: 100,
    archived: false,
  },
];

const sampleTransactions: Transaction[] = [
  {
    id: "tx-sal-12",
    date: "2026-12-01",
    type: "income",
    amount: 280_000,
    accountId: "acc-bank",
    categoryId: "cat-salary",
    payee: "機密株式会社給与振込",
    description: "機密メモ給与明細",
    rawEventIds: ["raw-secret-1"],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "tx-rent-10",
    date: "2026-10-27",
    type: "expense",
    amount: 72_000,
    accountId: "acc-bank",
    categoryId: "cat-housing",
    payee: "秘密不動産管理会社",
    description: "家賃振込 301号室",
    rawEventIds: ["raw-secret-2"],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "tx-rent-11",
    date: "2026-11-27",
    type: "expense",
    amount: 72_000,
    accountId: "acc-bank",
    categoryId: "cat-housing",
    payee: "秘密不動産管理会社",
    description: "家賃振込 301号室",
    rawEventIds: ["raw-secret-3"],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "tx-rent-12",
    date: "2026-12-27",
    type: "expense",
    amount: 72_000,
    accountId: "acc-bank",
    categoryId: "cat-housing",
    payee: "秘密不動産管理会社",
    description: "家賃振込 301号室",
    rawEventIds: ["raw-secret-4"],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "tx-food-12",
    date: "2026-12-05",
    type: "expense",
    amount: 4_500,
    accountId: "acc-cash",
    categoryId: "cat-food",
    payee: "プライベートスーパー本店",
    description: "個人的な買い物メモ",
    rawEventIds: ["raw-secret-5"],
    createdAt: NOW,
    updatedAt: NOW,
  },
];

const sampleBudgets: Budget[] = [
  { id: "b-all", limitAmount: 150_000 },
  {
    id: "b-food",
    categoryId: "cat-food",
    yearMonth: "2026-12",
    limitAmount: 40_000,
  },
];

describe("passkeySummaryBridge: プライバシー最小化サマリー構築", () => {
  test("生取引ログ・個別加盟店名・メモを一切含めず正確な数値サマリーのみ生成する", () => {
    const payload = buildMoneyKeeperSummaryPayload({
      accounts: sampleAccounts,
      transactions: sampleTransactions,
      categories: sampleCategories,
      budgets: sampleBudgets,
      yearMonth: "2026-12",
      generatedAt: NOW,
    });

    expect(payload.schema).toBe(MONEY_KEEPER_SUMMARY_PAYLOAD_SCHEMA);
    expect(payload.yearMonth).toBe("2026-12");
    expect(payload.activeAccountCount).toBe(2);
    // 初期(320,000) + 収入(280,000) - 支出(72,000*3 + 4,500 = 220,500) = 379,500
    expect(payload.totalAssetsYen).toBe(379_500);
    expect(payload.monthlyIncomeYen).toBe(280_000);
    expect(payload.monthlyExpenseYen).toBe(76_500);
    expect(payload.monthlyNetYen).toBe(203_500);

    expect(payload.budgets.length).toBe(2);
    expect(payload.budgets[0]?.label).toBe("全体支出");
    expect(payload.budgets[1]?.label).toBe("食費");
    expect(payload.budgets[1]?.spentYen).toBe(4_500);
    expect(payload.budgets[1]?.remainingYen).toBe(35_500);

    // 定期支出サマリーはカテゴリ名「住居」のみを含み、加盟店名・メモを一切含まない
    expect(payload.recurringItems.length).toBe(1);
    expect(payload.recurringItems[0]).toEqual({
      label: "住居",
      estimatedYen: 72_000,
      nextDate: "2027-01-27",
      cycle: "monthly",
    });

    // シリアライズ JSON 内に生取引・加盟店名・メモ・rawEventId が 1 文字も含まれないことを検証
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("機密株式会社");
    expect(serialized).not.toContain("機密メモ");
    expect(serialized).not.toContain("秘密不動産");
    expect(serialized).not.toContain("301号室");
    expect(serialized).not.toContain("プライベートスーパー");
    expect(serialized).not.toContain("個人的な買い物メモ");
    expect(serialized).not.toContain("raw-secret-");
    expect(serialized).not.toContain("tx-rent-");
  });

  test("予算は最大 12 件、定期支出候補は最大 20 件へ上限制限される", () => {
    const manyBudgets: Budget[] = Array.from({ length: 20 }, (_, i) => ({
      id: `b-${i}`,
      limitAmount: (i + 1) * 1000,
    }));
    const manyCategories: Category[] = Array.from({ length: 25 }, (_, i) => ({
      id: `cat-r-${i}`,
      name: `固定費${i}`,
      kind: "expense",
      color: "#90a4ae",
      icon: "category",
      sortOrder: i,
      archived: false,
    }));
    const manyTxs: Transaction[] = manyCategories.flatMap((cat, i) => [
      {
        id: `tx-m1-${i}`,
        date: "2026-11-10",
        type: "expense",
        amount: 1000 + i * 100,
        accountId: "acc-bank",
        categoryId: cat.id,
        payee: `秘密店舗${i}`,
        description: `秘密詳細${i}`,
        rawEventIds: [],
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: `tx-m2-${i}`,
        date: "2026-12-10",
        type: "expense",
        amount: 1000 + i * 100,
        accountId: "acc-bank",
        categoryId: cat.id,
        payee: `秘密店舗${i}`,
        description: `秘密詳細${i}`,
        rawEventIds: [],
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);

    const payload = buildMoneyKeeperSummaryPayload({
      accounts: sampleAccounts,
      transactions: manyTxs,
      categories: manyCategories,
      budgets: manyBudgets,
      yearMonth: "2026-12",
      generatedAt: NOW,
    });

    expect(payload.budgets.length).toBe(ANKRED_MAX_SUMMARY_BUDGETS);
    expect(payload.recurringItems.length).toBe(
      ANKRED_MAX_SUMMARY_RECURRING_ITEMS,
    );
    expect(JSON.stringify(payload)).not.toContain("秘密店舗");
  });
});

describe("passkeySummaryBridge: ゼロ知識暗号化・二重ラップ・改ざん検知", () => {
  const payload = buildMoneyKeeperSummaryPayload({
    accounts: sampleAccounts,
    transactions: sampleTransactions,
    categories: sampleCategories,
    budgets: sampleBudgets,
    yearMonth: "2026-12",
    generatedAt: NOW,
  });

  test("WebAuthn PRF と PBKDF2 パスフレーズの二重ラップ封筒が両経路で完全往復復号でき、毎回 IV が一意である", async () => {
    const prfSecret = new Uint8Array(32);
    crypto.getRandomValues(prfSecret);
    const prfSalt1 = generatePasskeyPrfSalt();
    const prfSalt2 = generatePasskeyPrfSalt();
    const credId = bytesToBase64(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));

    const env1 = await encryptMoneyKeeperSummaryEnvelope(payload, {
      passphrase: "correct-horse-battery-staple",
      webAuthnPrf: {
        rpId: ANKRED_PASSKEY_DEFAULT_RP_ID,
        credentialId: credId,
        prfSalt: prfSalt1,
        prfSecret,
      },
      exportedAt: NOW,
    });

    const env2 = await encryptMoneyKeeperSummaryEnvelope(payload, {
      passphrase: "correct-horse-battery-staple",
      webAuthnPrf: {
        rpId: ANKRED_PASSKEY_DEFAULT_RP_ID,
        credentialId: credId,
        prfSalt: prfSalt2,
        prfSecret,
      },
      exportedAt: NOW,
    });

    expect(env1.schema).toBe(ANKRED_E2EE_SUMMARY_SCHEMA);
    expect(env1.producer).toBe("money-keeper");
    expect(env1.keyWraps.length).toBe(2);

    // すべての IV と暗号文が毎回一意であること（IV 再利用ゼロ）
    const ivSet = new Set<string>([
      env1.payloadIv,
      env2.payloadIv,
      ...env1.keyWraps.map((w) => w.wrapIv),
      ...env2.keyWraps.map((w) => w.wrapIv),
    ]);
    expect(ivSet.size).toBe(6);
    expect(env1.ciphertext).not.toBe(env2.ciphertext);

    // PBKDF2 パスフレーズ経路で復号
    const decByPass = await decryptSummaryWithPassphrase(
      JSON.stringify(env1),
      "correct-horse-battery-staple",
    );
    expect(decByPass).toEqual(payload);

    // WebAuthn PRF 経路で復号
    const decByPrf = await decryptSummaryWithPrfSecret(
      JSON.stringify(env1),
      prfSecret,
      credId,
    );
    expect(decByPrf).toEqual(payload);
  });

  test("改ざん・誤パスフレーズ・誤 PRF・AAD/スキーマ不一致・不正 iterations をすべて厳格拒否する", async () => {
    const prfSecret = new Uint8Array(32);
    crypto.getRandomValues(prfSecret);
    const wrongPrf = new Uint8Array(32);
    crypto.getRandomValues(wrongPrf);
    const prfSalt = generatePasskeyPrfSalt();
    const credId = bytesToBase64(new Uint8Array([9, 8, 7, 6]));

    const env = await encryptMoneyKeeperSummaryEnvelope(payload, {
      passphrase: "strong-passphrase-2026",
      pbkdf2Iterations: ANKRED_PBKDF2_DEFAULT_ITERATIONS,
      webAuthnPrf: {
        rpId: ANKRED_PASSKEY_DEFAULT_RP_ID,
        credentialId: credId,
        prfSalt,
        prfSecret,
      },
      exportedAt: NOW,
    });

    // 誤パスフレーズ・誤 PRF
    await expect(
      decryptSummaryWithPassphrase(env, "wrong-passphrase-2026"),
    ).rejects.toThrow();
    await expect(
      decryptSummaryWithPrfSecret(env, wrongPrf, credId),
    ).rejects.toThrow();

    // ciphertext 1 ビット改ざん
    const tamperedCipherBytes = Uint8Array.from(atob(env.ciphertext), (c) =>
      c.charCodeAt(0),
    );
    tamperedCipherBytes[0] ^= 0x01;
    const tamperedCipherEnv = {
      ...env,
      ciphertext: bytesToBase64(tamperedCipherBytes),
    };
    await expect(
      decryptSummaryWithPassphrase(tamperedCipherEnv, "strong-passphrase-2026"),
    ).rejects.toThrow();
    await expect(
      decryptSummaryWithPrfSecret(tamperedCipherEnv, prfSecret, credId),
    ).rejects.toThrow();

    // wrappedDek 改ざん
    const pbkdfWrap = env.keyWraps.find((w) => w.kind === "pbkdf2-sha256");
    expect(pbkdfWrap).toBeDefined();
    if (pbkdfWrap && pbkdfWrap.kind === "pbkdf2-sha256") {
      const wrappedBytes = Uint8Array.from(atob(pbkdfWrap.wrappedDek), (c) =>
        c.charCodeAt(0),
      );
      wrappedBytes[0] ^= 0x80;
      const tamperedWrapEnv = {
        ...env,
        keyWraps: [{ ...pbkdfWrap, wrappedDek: bytesToBase64(wrappedBytes) }],
      };
      await expect(
        decryptSummaryWithPassphrase(tamperedWrapEnv, "strong-passphrase-2026"),
      ).rejects.toThrow();
    }

    // 不正 producer / schema（AAD / 契約不一致）拒否
    expect(() =>
      parseAndValidateSummaryEnvelope({
        ...env,
        producer: "other-app",
      }),
    ).toThrow();
    expect(() =>
      parseAndValidateSummaryEnvelope({
        ...env,
        schema: "ankred-e2ee-summary-v999",
      }),
    ).toThrow();

    // 不正 iterations（210,000 未満・600,000 超・小数）を暗号化・復号双方で拒否
    for (const badIter of [1, 100_000, 209_999, 600_001, 210_000.5]) {
      await expect(
        encryptMoneyKeeperSummaryEnvelope(payload, {
          passphrase: "strong-passphrase-2026",
          pbkdf2Iterations: badIter,
        }),
      ).rejects.toThrow();

      if (pbkdfWrap && pbkdfWrap.kind === "pbkdf2-sha256") {
        await expect(
          decryptSummaryWithPassphrase(
            {
              ...env,
              keyWraps: [{ ...pbkdfWrap, iterations: badIter }],
            },
            "strong-passphrase-2026",
          ),
        ).rejects.toThrow();
      }
    }

    // 鍵ラップ未指定は拒否
    await expect(
      encryptMoneyKeeperSummaryEnvelope(payload, {}),
    ).rejects.toThrow();
  });

  test("RP ID 解決が ank.red / サブドメイン / localhost 開発環境を適切に切替える", () => {
    expect(resolvePasskeyRpId("ank.red")).toBe("ank.red");
    expect(resolvePasskeyRpId("money.ank.red")).toBe("ank.red");
    expect(resolvePasskeyRpId("unirk.ank.red")).toBe("ank.red");
    expect(resolvePasskeyRpId("localhost")).toBe("localhost");
    expect(resolvePasskeyRpId("127.0.0.1")).toBe("127.0.0.1");
    expect(resolvePasskeyRpId("")).toBe("ank.red");
  });
});
