import { describe, expect, test } from "bun:test";
import type { MarkdownBlockData } from "../src/core/markdown.ts";
import {
  renderSafeMarkdown,
  sanitizeMarkdownUrl,
} from "../src/core/markdown.ts";
import type { Account, Category, Transaction } from "../src/core/types.ts";
import { DEFAULT_ACCOUNT_CATEGORY_IDS } from "../src/core/types.ts";

describe("markdown: XSS 安全サニタイズ描画", () => {
  test("見出し・リスト・コードブロック・強調を正しく変換する", () => {
    const md = [
      "# 見出し1",
      "",
      "通常テキスト **太字** と *斜体* と `inline`",
      "",
      "- 項目A",
      "- 項目B",
      "",
      "```ts",
      "const x = '<script>';",
      "```",
    ].join("\n");

    const html = renderSafeMarkdown(md);
    expect(html).toContain("<h1>見出し1</h1>");
    expect(html).toContain("<strong>太字</strong>");
    expect(html).toContain("<em>斜体</em>");
    expect(html).toContain("<code>inline</code>");
    expect(html).toContain("<ul>");
    expect(html).toContain("<li>項目A</li>");
    expect(html).toContain(
      "<pre><code>const x = &#39;&lt;script&gt;&#39;;</code></pre>",
    );
  });

  test("生 HTML タグと危険スキーム（javascript: / vbscript: / data: / //evil.com）を遮断する", () => {
    expect(sanitizeMarkdownUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("java\tscript:alert(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("vbscript:msgbox(1)")).toBeNull();
    expect(
      sanitizeMarkdownUrl("data:text/html,<script>alert(1)</script>"),
    ).toBeNull();
    expect(sanitizeMarkdownUrl("//evil.example/phish")).toBeNull();
    expect(sanitizeMarkdownUrl("https://ank.red")).toBe("https://ank.red");
    expect(sanitizeMarkdownUrl("/dashboard")).toBe("/dashboard");

    const maliciousMd = [
      '<script>alert("xss")</script>',
      '<img src=x onerror="alert(1)">',
      "[危険リンク](javascript:alert(1))",
      "[プロトコル相対](//evil.example/steal)",
      "![危険画像](//evil.example/pixel.png)",
      "[安全リンク](https://ank.red)",
    ].join("\n\n");

    const html = renderSafeMarkdown(maliciousMd);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain('href="//evil.example');
    expect(html).not.toContain('src="//evil.example');
    expect(html).toContain('href="https://ank.red"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  test("安全な {{数式}} を埋め込み展開し、危険識別子はエラー無害化する", () => {
    const vars = new Map<string, number>([
      ["今月の収入", 200_000],
      ["食費", 15_000],
    ]);
    const md = [
      "残余目安: {{今月の収入 * 0.2 - 食費}} 円",
      "不正入力: {{constructor}}",
      "`コード内は展開しない {{1 + 1}}`",
    ].join("\n\n");

    const html = renderSafeMarkdown(md, { formulaVariables: vars });
    expect(html).toContain('<span class="mk-formula-value">25,000</span>');
    expect(html).toContain('class="mk-formula-error"');
    expect(html).toContain("<code>コード内は展開しない {{1 + 1}}</code>");
  });

  test("[MK-07] 外部 http(s) 画像の img 自動ビーコンを禁止し、URL 内の * / _ 保護とサブパス相対解決を行う", () => {
    const md = [
      "![外部トラッカー](https://tracker.example/pixel.png)",
      "![ローカルアイコン](./pwa/icon.png)",
      "[複合記号URL](https://example.com/path_with_underscores/*star*item)",
      "[ダッシュボードへ](/dashboard)",
    ].join("\n\n");

    const html = renderSafeMarkdown(md, { basePath: "/money-keeper/" });

    // 外部画像は <img> ではなく安全な外部リンクとして描画する
    expect(html).not.toContain('<img src="https://tracker.example');
    expect(html).toContain('href="https://tracker.example/pixel.png"');
    expect(html).toContain('rel="noopener noreferrer"');

    // ローカル相対画像のみ <img> を許可し、サブパスを解決する
    expect(html).toContain('<img src="/money-keeper/pwa/icon.png"');

    // URL 内の * や _ が <em> へ破壊されないこと
    expect(html).toContain(
      'href="https://example.com/path_with_underscores/*star*item"',
    );
    expect(html).not.toContain("<em>star</em>");

    // サブパス配信時の相対リンク解決
    expect(html).toContain('href="/money-keeper/dashboard"');
  });

  test("組み込みデータブロック 6 種と件数クランプ（1〜20）を正しく展開し、コードブロック内は展開しない", () => {
    const account: Account = {
      id: "acc-1",
      name: "メイン銀行",
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
      linkBehavior: "none",
      initialBalance: 100_000,
      color: "#1e88e5",
      sortOrder: 0,
      archived: false,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const passthroughAccount: Account = {
      id: "acc-pass",
      name: "デビット通過枠",
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.passthrough,
      initialBalance: 0,
      sortOrder: 1,
      archived: false,
      linkedAccountId: "acc-1",
      linkBehavior: "merge_detail",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const category: Category = {
      id: "cat-1",
      name: "食費",
      kind: "expense",
      color: "#e53935",
      icon: "restaurant",
      sortOrder: 0,
      archived: false,
    };
    const txs: Transaction[] = Array.from({ length: 25 }, (_, i) => ({
      id: `tx-${i + 1}`,
      date: `2026-12-${String((i % 28) + 1).padStart(2, "0")}`,
      type: "expense",
      amount: 1000 + i,
      accountId: "acc-1",
      categoryId: "cat-1",
      payee: `店舗${i + 1}`,
      description: `メモ${i + 1}`,
      rawEventIds: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    }));

    const blockData: MarkdownBlockData = {
      yearMonth: "2026-12",
      monthlySummary: {
        yearMonth: "2026-12",
        incomeTotal: 300_000,
        expenseTotal: 120_000,
        netAmount: 180_000,
        transferTotal: 0,
        transactionCount: 25,
      },
      categoryExpenses: [
        {
          categoryId: "cat-1",
          categoryName: "食費",
          color: "#e53935",
          icon: "restaurant",
          amount: 120_000,
          percentage: 100,
          transactionCount: 25,
        },
      ],
      accountBalances: [
        {
          accountId: account.id,
          accountName: account.name,
          categoryId: account.categoryId,
          categoryName: "銀行口座",
          showBalance: true,
          includeInTotalAssets: true,
          includeInSpendable: true,
          archived: false,
          initialBalance: 100_000,
          currentBalance: 280_000,
          incomeTotal: 300_000,
          expenseTotal: 120_000,
          transferInTotal: 0,
          transferOutTotal: 0,
        },
        {
          accountId: passthroughAccount.id,
          accountName: passthroughAccount.name,
          categoryId: passthroughAccount.categoryId,
          categoryName: "通過枠・連携履歴",
          showBalance: false,
          includeInTotalAssets: false,
          includeInSpendable: false,
          archived: false,
          initialBalance: 0,
          currentBalance: 0,
          incomeTotal: 0,
          expenseTotal: 0,
          transferInTotal: 0,
          transferOutTotal: 0,
        },
      ],
      totalAssets: 280_000,
      spendableBalance: 280_000,
      recentTransactions: txs,
      budgetProgresses: [
        {
          budgetId: "b-1",
          categoryId: "cat-1",
          limitAmount: 100_000,
          spentAmount: 120_000,
          remainingAmount: -20_000,
          usageRate: 1.2,
          usagePercent: 120,
          isOverBudget: true,
        },
      ],
      dailyCashflows: [
        {
          date: "2026-12-01",
          incomeTotal: 300_000,
          expenseTotal: 1000,
          netAmount: 299_000,
          transactionCount: 2,
        },
      ],
      categoriesById: new Map([[category.id, category]]),
      accountsById: new Map([[account.id, account]]),
    };

    const md = [
      "{{ブロック:今月の収支}}",
      "{{block:categories}}",
      "{{ブロック:口座残高}}",
      "{{block:budgets}}",
      "{{ブロック:カレンダー}}",
      "```\n{{ブロック:今月の収支}}\n```",
    ].join("\n\n");

    const html = renderSafeMarkdown(md, { blockData });
    expect(html).toContain("mk-block-summary");
    expect(html).toContain("¥280,000");
    expect(html).toContain("mk-block-categories");
    expect(html).toContain("食費");
    expect(html).toContain("mk-block-balances");
    expect(html).toContain("メイン銀行");
    expect(html).not.toContain("デビット通過枠");
    expect(html).toContain("mk-block-budgets");
    expect(html).toContain("is-over");
    expect(html).toContain("mk-block-calendar");
    expect(html).toContain("+300,000");
    expect(html).toContain("<pre><code>{{ブロック:今月の収支}}</code></pre>");

    // 件数クランプ検証: 0 -> 1件、99 -> 20件
    const recent0 = renderSafeMarkdown("{{ブロック:最近の取引(0)}}", {
      blockData,
    });
    expect(recent0.match(/class="mk-tx-row"/g)?.length).toBe(1);

    const recent99 = renderSafeMarkdown("{{block:recent(99)}}", { blockData });
    expect(recent99.match(/class="mk-tx-row"/g)?.length).toBe(20);
  });

  test("組み込みブロック内の悪意ある口座名・カテゴリ名・店名・不正カラーコードを XSS 無害化する", () => {
    const evilAccount: Account = {
      id: "acc-evil",
      name: '<script>alert("acc")</script>',
      categoryId: DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash,
      linkBehavior: "none",
      initialBalance: 0,
      color: 'red;background:url("javascript:alert(1)")',
      sortOrder: 0,
      archived: false,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const evilCategory: Category = {
      id: "cat-evil",
      name: '<img src=x onerror="alert(1)">',
      kind: "expense",
      color: "not-a-hex",
      icon: "category",
      sortOrder: 0,
      archived: false,
    };
    const blockData: MarkdownBlockData = {
      yearMonth: "2026-12",
      monthlySummary: {
        yearMonth: "2026-12",
        incomeTotal: 0,
        expenseTotal: 500,
        netAmount: -500,
        transferTotal: 0,
        transactionCount: 1,
      },
      categoryExpenses: [
        {
          categoryId: "cat-evil",
          categoryName: evilCategory.name,
          color: evilCategory.color,
          icon: "category",
          amount: 500,
          percentage: 100,
          transactionCount: 1,
        },
      ],
      accountBalances: [
        {
          accountId: evilAccount.id,
          accountName: evilAccount.name,
          categoryId: evilAccount.categoryId,
          categoryName: "銀行口座",
          showBalance: true,
          includeInTotalAssets: true,
          includeInSpendable: true,
          archived: false,
          initialBalance: 0,
          currentBalance: -500,
          incomeTotal: 0,
          expenseTotal: 500,
          transferInTotal: 0,
          transferOutTotal: 0,
        },
      ],
      totalAssets: -500,
      spendableBalance: -500,
      recentTransactions: [
        {
          id: "tx-evil",
          date: "2026-12-01",
          type: "expense",
          amount: 500,
          accountId: "acc-evil",
          categoryId: "cat-evil",
          payee: '"><svg onload=alert(1)>',
          description: "<script>evil()</script>",
          rawEventIds: [],
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      budgetProgresses: [
        {
          budgetId: "b-evil",
          categoryId: "cat-evil",
          limitAmount: 1000,
          spentAmount: 500,
          remainingAmount: 500,
          usageRate: 0.5,
          usagePercent: 50,
          isOverBudget: false,
        },
      ],
      dailyCashflows: [],
      categoriesById: new Map([[evilCategory.id, evilCategory]]),
      accountsById: new Map([[evilAccount.id, evilAccount]]),
    };

    const html = renderSafeMarkdown(
      [
        "{{ブロック:カテゴリ別支出}}",
        "{{ブロック:口座残高}}",
        "{{ブロック:最近の取引(5)}}",
        "{{ブロック:予算}}",
      ].join("\n\n"),
      { blockData },
    );

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("javascript:");
    expect(html).toContain(
      "&lt;script&gt;alert(&quot;acc&quot;)&lt;/script&gt;",
    );
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("background-color:#90a4ae");
  });
});
