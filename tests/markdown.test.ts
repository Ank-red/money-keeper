import { describe, expect, test } from "bun:test";
import { renderSafeMarkdown, sanitizeMarkdownUrl } from "../src/core/markdown";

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
});
