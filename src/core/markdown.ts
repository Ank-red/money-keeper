/**
 * XSS 安全な Markdown サニタイズレンダラー
 *
 * 生 HTML タグの実行を完全に禁止し、`javascript:` / `vbscript:` / 危険な `data:` /
 * プロトコル相対 URL (`//evil.com`) を遮断し、外部 `http(s)://` 画像の自動ビーコン読み込みも
 * 禁止した上で、安全な Markdown 要素のみ HTML 化する。
 * 任意で `{{数式}}` の安全な計算値埋め込み（`formulaParser.ts` 経由）にも対応する。
 */

import { evaluateFormula } from "./formulaParser";
import { normalizeBasePath } from "./router";

/** Markdown 描画オプション */
export interface RenderMarkdownOptions {
  /** `{{式}}` で参照できる安全な数値変数マップ */
  formulaVariables?: ReadonlyMap<string, number> | Record<string, number>;
  /** サブパス配信時のベースパス（例: `"/money-keeper/"`） */
  basePath?: string;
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

/** 外部 HTTP(S) スキーム URL かを判定する */
function isExternalHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/**
 * サブパス配信環境を考慮してローカル相対リンク URL を解決する
 */
export function resolveMarkdownRelativeUrl(
  safeUrl: string,
  basePath?: string,
): string {
  if (
    isExternalHttpUrl(safeUrl) ||
    /^mailto:/i.test(safeUrl) ||
    safeUrl.startsWith("#")
  ) {
    return safeUrl;
  }
  if (!basePath) {
    return safeUrl;
  }

  const normalizedBase = normalizeBasePath(basePath);
  if (normalizedBase === "/") {
    return safeUrl;
  }

  if (safeUrl.startsWith(normalizedBase)) {
    return safeUrl;
  }

  // `./foo` や `/foo` や `foo` をベースパス配下へ安全に結合
  const stripped = safeUrl.replace(/^(?:\.\/|\/+)/, "");
  return `${normalizedBase}${stripped}`;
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

/** インライン強調記法（太字・斜体）を適用する */
function applyEmphasisMarkdown(text: string): string {
  let out = text;
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
  out = out.replace(
    /(^|[\s(>])__([^_\n]+)__(?=[\s.,!?:;)<]|$)/g,
    "$1<strong>$2</strong>",
  );
  out = out.replace(
    /(^|[\s(>])_([^_\n]+)_(?=[\s.,!?:;)<]|$)/g,
    "$1<em>$2</em>",
  );
  return out;
}

function renderInlineMarkdown(
  escapedText: string,
  options?: RenderMarkdownOptions,
): string {
  // コードスパン・リンク・画像・数式結果をプレースホルダへ退避して強調記法の誤適用を防ぐ
  const protectedTokens: string[] = [];
  const stashToken = (html: string): string => {
    const idx = protectedTokens.length;
    protectedTokens.push(html);
    return `\u0000MKTOKEN${idx}\u0000`;
  };

  let working = escapedText.replace(/`([^`\n]+)`/g, (_, code: string) =>
    stashToken(`<code>${code}</code>`),
  );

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
        return stashToken(
          `<span class="mk-formula-value">${escapeHtml(evaluated.value.toLocaleString())}</span>`,
        );
      }
      return stashToken(
        `<span class="mk-formula-error">[式エラー: ${escapeHtml(evaluated.error)}]</span>`,
      );
    });
  }

  // 画像 `![alt](url)`（外部 http(s):// 画像は自動ビーコン発火を禁止し安全なリンク表記へ変換する）
  working = working.replace(
    /!\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g,
    (_, alt: string, rawUrl: string) => {
      const safeUrl = sanitizeMarkdownUrl(rawUrl.replace(/&amp;/g, "&"));
      if (!safeUrl || safeUrl.startsWith("#")) {
        return stashToken(
          `<span class="mk-blocked-link">[不正な画像URLを遮断]</span>`,
        );
      }
      if (isExternalHttpUrl(safeUrl) || /^mailto:/i.test(safeUrl)) {
        const linkLabel = alt || escapeHtml(safeUrl);
        return stashToken(
          `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="mk-external-image-link">[外部画像: ${linkLabel}]</a>`,
        );
      }
      const resolvedSrc = resolveMarkdownRelativeUrl(
        safeUrl,
        options?.basePath,
      );
      return stashToken(
        `<img src="${escapeHtml(resolvedSrc)}" alt="${alt}" loading="lazy" />`,
      );
    },
  );

  // リンク `[label](url)`（URL 内の `*` / `_` が強調記法に食われないようトークン保護する）
  working = working.replace(
    /\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g,
    (_, label: string, rawUrl: string) => {
      const safeUrl = sanitizeMarkdownUrl(rawUrl.replace(/&amp;/g, "&"));
      const formattedLabel = applyEmphasisMarkdown(label);
      if (!safeUrl) {
        return stashToken(
          `${formattedLabel} <span class="mk-blocked-link">(安全でないURLを遮断)</span>`,
        );
      }
      const isExternal = isExternalHttpUrl(safeUrl);
      const href = isExternal
        ? safeUrl
        : resolveMarkdownRelativeUrl(safeUrl, options?.basePath);
      const relAttrs = isExternal
        ? ' target="_blank" rel="noopener noreferrer"'
        : "";
      return stashToken(
        `<a href="${escapeHtml(href)}"${relAttrs}>${formattedLabel}</a>`,
      );
    },
  );

  // 太字 / 斜体（保護済みリンク URL やコードスパンには一切干渉しない）
  working = applyEmphasisMarkdown(working);

  // 退避したトークンを復元（リンクラベル内にネストしたコードスパンも復元できるよう反復）
  let prev = "";
  while (prev !== working) {
    prev = working;
    working = working.replace(
      /\u0000MKTOKEN(\d+)\u0000/g,
      (_, idxStr: string) => {
        return protectedTokens[Number(idxStr)] ?? "";
      },
    );
  }
  return working;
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
