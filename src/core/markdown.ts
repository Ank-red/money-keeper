/**
 * XSS 安全な Markdown サニタイズレンダラー
 *
 * 生 HTML タグの実行を完全に禁止し、`javascript:` / `vbscript:` / 危険な `data:` /
 * プロトコル相対 URL (`//evil.com`) を遮断した上で、安全な Markdown 要素のみ HTML 化する。
 * 任意で `{{数式}}` の安全な計算値埋め込み（`formulaParser.ts` 経由）にも対応する。
 */

import { evaluateFormula } from "./formulaParser";

/** Markdown 描画オプション */
export interface RenderMarkdownOptions {
  /** `{{式}}` で参照できる安全な数値変数マップ */
  formulaVariables?: ReadonlyMap<string, number> | Record<string, number>;
}

const CONTROL_AND_SPACE_PATTERN = /[\u0000-\u0020\u007f]+/g;

/** HTML 特殊文字を完全にエスケープする */
export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Markdown 内のリンク / 画像 URL を安全検証する
 *
 * `javascript:`・`vbscript:`・`data:`・`//evil.com` のようなプロトコル相対 URL を遮断し、
 * 安全な相対パス（単一 `/` または `#`）および `http:` / `https:` / `mailto:` のみ許可する。
 */
export function sanitizeMarkdownUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== "string") {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return null;
  }

  // 制御文字・空白混入（例: "java\tscript:"）を除去した正規化文字列でスキーム判定する
  const normalized = trimmed.replace(CONTROL_AND_SPACE_PATTERN, "");
  if (normalized.length === 0) {
    return null;
  }

  // プロトコル相対 URL（//example.com）は外部リダイレクトの抜け道になるため必ず拒否
  if (normalized.startsWith("//") || normalized.startsWith("\\")) {
    return null;
  }

  if (normalized.startsWith("/") || normalized.startsWith("#")) {
    return trimmed;
  }

  const lower = normalized.toLowerCase();
  if (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("mailto:")
  ) {
    return trimmed;
  }

  // スキーム指定らしき `:` を含む場合は未知/危険スキームとして拒否
  const colonIdx = normalized.indexOf(":");
  if (colonIdx !== -1) {
    return null;
  }

  // スキームなしの単純相対パス（例: "dashboard", "./memo"）のみ許可
  return trimmed;
}

function renderInlineMarkdown(
  escapedText: string,
  options?: RenderMarkdownOptions,
): string {
  // コードスパン内を保護するためプレースホルダへ退避
  const codeSpans: string[] = [];
  let working = escapedText.replace(/`([^`\n]+)`/g, (_, code: string) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000CODESPAN${idx}\u0000`;
  });

  // `{{数式}}` の安全な展開（コードスパン外のみ）
  if (options?.formulaVariables) {
    working = working.replace(/\{\{([^{}\n]+)\}\}/g, (_, expr: string) => {
      const unescapedExpr = expr
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
      const evaluated = evaluateFormula(
        unescapedExpr,
        options.formulaVariables,
      );
      if (evaluated.ok) {
        return `<span class="mk-formula-value">${escapeHtml(evaluated.value.toLocaleString())}</span>`;
      }
      return `<span class="mk-formula-error">[式エラー: ${escapeHtml(evaluated.error)}]</span>`;
    });
  }

  // 画像 `![alt](url)`（URL 内の 1 段括弧ペアまで対応）
  working = working.replace(
    /!\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g,
    (_, alt: string, rawUrl: string) => {
      const safeUrl = sanitizeMarkdownUrl(rawUrl.replace(/&amp;/g, "&"));
      if (!safeUrl) {
        return `<span class="mk-blocked-link">[不正な画像URLを遮断]</span>`;
      }
      return `<img src="${escapeHtml(safeUrl)}" alt="${alt}" loading="lazy" />`;
    },
  );

  // リンク `[label](url)`（URL 内の 1 段括弧ペアまで対応）
  working = working.replace(
    /\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g,
    (_, label: string, rawUrl: string) => {
      const safeUrl = sanitizeMarkdownUrl(rawUrl.replace(/&amp;/g, "&"));
      if (!safeUrl) {
        return `${label} <span class="mk-blocked-link">(安全でないURLを遮断)</span>`;
      }
      const isExternal = /^https?:\/\//i.test(safeUrl);
      const relAttrs = isExternal
        ? ' target="_blank" rel="noopener noreferrer"'
        : "";
      return `<a href="${escapeHtml(safeUrl)}"${relAttrs}>${label}</a>`;
    },
  );

  // 太字 **text** / 斜体 *text*
  working = working.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  working = working.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");

  // 退避したコードスパンを復元
  return working.replace(/\u0000CODESPAN(\d+)\u0000/g, (_, idxStr: string) => {
    return codeSpans[Number(idxStr)] ?? "";
  });
}

/**
 * Markdown 文字列を XSS 安全な HTML 文字列へ変換する
 */
export function renderSafeMarkdown(
  markdown: string,
  options?: RenderMarkdownOptions,
): string {
  if (typeof markdown !== "string" || markdown.trim().length === 0) {
    return "";
  }

  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const htmlChunks: string[] = [];

  let inCodeBlock = false;
  let codeLines: string[] = [];
  let listMode: "ul" | "ol" | null = null;
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) {
      return;
    }
    const content = paragraphLines
      .map((line) => renderInlineMarkdown(escapeHtml(line), options))
      .join("<br />");
    htmlChunks.push(`<p>${content}</p>`);
    paragraphLines = [];
  };

  const flushList = () => {
    if (!listMode) {
      return;
    }
    htmlChunks.push(`</${listMode}>`);
    listMode = null;
  };

  for (const rawLine of lines) {
    if (rawLine.trimStart().startsWith("```")) {
      flushParagraph();
      flushList();
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLines = [];
      } else {
        htmlChunks.push(
          `<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`,
        );
        inCodeBlock = false;
        codeLines = [];
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(rawLine);
      continue;
    }

    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      flushParagraph();
      flushList();
      continue;
    }

    if (/^(?:---+|===+|\*\*\*+)$/.test(trimmed)) {
      flushParagraph();
      flushList();
      htmlChunks.push("<hr />");
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushParagraph();
      flushList();
      const level = headingMatch[1].length;
      const body = renderInlineMarkdown(escapeHtml(headingMatch[2]), options);
      htmlChunks.push(`<h${level}>${body}</h${level}>`);
      continue;
    }

    const blockquoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (blockquoteMatch) {
      flushParagraph();
      flushList();
      const body = renderInlineMarkdown(
        escapeHtml(blockquoteMatch[1]),
        options,
      );
      htmlChunks.push(`<blockquote><p>${body}</p></blockquote>`);
      continue;
    }

    const ulMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      flushParagraph();
      if (listMode !== "ul") {
        flushList();
        listMode = "ul";
        htmlChunks.push("<ul>");
      }
      htmlChunks.push(
        `<li>${renderInlineMarkdown(escapeHtml(ulMatch[1]), options)}</li>`,
      );
      continue;
    }

    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      flushParagraph();
      if (listMode !== "ol") {
        flushList();
        listMode = "ol";
        htmlChunks.push("<ol>");
      }
      htmlChunks.push(
        `<li>${renderInlineMarkdown(escapeHtml(olMatch[1]), options)}</li>`,
      );
      continue;
    }

    flushList();
    paragraphLines.push(rawLine);
  }

  if (inCodeBlock) {
    htmlChunks.push(
      `<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`,
    );
  }
  flushParagraph();
  flushList();

  return htmlChunks.join("\n");
}
