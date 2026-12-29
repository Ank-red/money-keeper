/**
 * XSS 安全な Markdown サニタイズレンダラー
 *
 * 生 HTML タグの実行を完全に禁止し、`javascript:` / `vbscript:` / 危険な `data:` / プロトコル相対 URL
 * (`//evil.com`) を遮断し、外部 `http(s)://` 画像の自動ビーコン読み込みも 禁止した上で、安全な Markdown 要素のみ
 * HTML 化する。 任意で `{{数式}}` の安全な計算値埋め込み（`formulaParser.ts` 経由）にも対応する。
 */

import { evaluateFormula } from "./formulaParser.ts";
import { normalizeBasePath } from "./router.ts";
import type {
  Account,
  AccountBalanceSummary,
  BudgetProgress,
  Category,
  CategoryExpenseSummary,
  DailyCashflowSummary,
  MonthlySummary,
  Transaction,
} from "./types.ts";

/** 組み込み Markdown データブロック描画用の集約データ */
export interface MarkdownBlockData {
  yearMonth: string;
  monthlySummary: MonthlySummary;
  categoryExpenses: readonly CategoryExpenseSummary[];
  accountBalances: readonly AccountBalanceSummary[];
  totalAssets: number;
  spendableBalance?: number;
  recentTransactions: readonly Transaction[];
  budgetProgresses: readonly BudgetProgress[];
  dailyCashflows: readonly DailyCashflowSummary[];
  categoriesById: ReadonlyMap<string, Category>;
  accountsById: ReadonlyMap<string, Account>;
}

/** Markdown 描画オプション */
export interface RenderMarkdownOptions {
  /** `{{式}}` で参照できる安全な数値変数マップ */
  formulaVariables?: ReadonlyMap<string, number> | Record<string, number>;
  /** `{{ブロック:...}}` / `{{block:...}}` で参照する家計簿集計データ */
  blockData?: MarkdownBlockData;
  /** サブパス配信時のベースパス（例: `"/money-keeper/"`） */
  basePath?: string;
}

const CONTROL_AND_SPACE_PATTERN = /[\u0000-\u0020\u007f]+/g;
const SAFE_HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const BLOCK_DIRECTIVE_PATTERN =
  /^\{\{\s*(?:ブロック|block)\s*[:：]\s*([^{}\n]+?)\s*\}\}$/i;
const RECENT_BLOCK_PATTERN =
  /^(?:最近の取引|recent)(?:\s*[（(]\s*(-?\d+)\s*[）)])?$/i;

/** カラーコードを 6 桁 HEX のみに厳格制限し、不正値はフォールバック色へ置換する */
function sanitizeBlockColor(color: string | undefined): string {
  return color && SAFE_HEX_COLOR_PATTERN.test(color) ? color : "#90a4ae";
}

/** 金額を日本円表記へフォーマットする */
function formatYen(amount: number): string {
  const rounded = Math.round(amount);
  return `¥${rounded.toLocaleString("ja-JP")}`;
}

/** 符号付き金額をフォーマットする */
function formatSignedYen(amount: number): string {
  const rounded = Math.round(amount);
  let sign = "";
  if (rounded > 0) {
    sign = "+";
  } else if (rounded < 0) {
    sign = "-";
  }
  return `${sign}¥${Math.abs(rounded).toLocaleString("ja-JP")}`;
}

/** 組み込みブロック：今月の収支 */
function renderSummaryBlock(data: MarkdownBlockData): string {
  const { monthlySummary, totalAssets, yearMonth } = data;
  const netClass =
    monthlySummary.netAmount >= 0 ? "mk-val-income" : "mk-val-expense";
  return [
    `<div class="mk-block mk-block-summary">`,
    `  <div class="mk-block-caption">${escapeHtml(yearMonth)} のサマリー</div>`,
    `  <div class="mk-summary-grid">`,
    `    <div class="mk-summary-card"><span class="mk-summary-label">総資産</span><strong class="mk-summary-value">${escapeHtml(formatYen(totalAssets))}</strong></div>`,
    `    <div class="mk-summary-card"><span class="mk-summary-label">今月の収入</span><strong class="mk-summary-value mk-val-income">${escapeHtml(formatYen(monthlySummary.incomeTotal))}</strong></div>`,
    `    <div class="mk-summary-card"><span class="mk-summary-label">今月の支出</span><strong class="mk-summary-value mk-val-expense">${escapeHtml(formatYen(monthlySummary.expenseTotal))}</strong></div>`,
    `    <div class="mk-summary-card"><span class="mk-summary-label">今月の収支</span><strong class="mk-summary-value ${netClass}">${escapeHtml(formatSignedYen(monthlySummary.netAmount))}</strong></div>`,
    `  </div>`,
    `</div>`,
  ].join("\n");
}

/** 組み込みブロック：カテゴリ別支出 */
function renderCategoriesBlock(data: MarkdownBlockData): string {
  if (data.categoryExpenses.length === 0) {
    return `<div class="mk-block mk-block-empty">${escapeHtml(data.yearMonth)} の支出データはありません。</div>`;
  }
  const rows = data.categoryExpenses.map((item) => {
    const color = sanitizeBlockColor(item.color);
    const pct = Math.max(0, Math.min(100, Math.round(item.percentage)));
    return [
      `  <div class="mk-cat-row">`,
      `    <div class="mk-cat-head">`,
      `      <span class="mk-cat-name"><span class="mk-color-dot" style="background-color:${color}"></span>${escapeHtml(item.categoryName)} <span class="mk-muted">(${item.transactionCount}件)</span></span>`,
      `      <span class="mk-cat-amount">${escapeHtml(formatYen(item.amount))} <span class="mk-muted">(${pct}%)</span></span>`,
      `    </div>`,
      `    <div class="mk-bar-track"><div class="mk-bar-fill" style="width:${pct}%;background-color:${color}"></div></div>`,
      `  </div>`,
    ].join("\n");
  });
  return `<div class="mk-block mk-block-categories">\n${rows.join("\n")}\n</div>`;
}

/** 組み込みブロック：口座残高 */
function renderBalancesBlock(data: MarkdownBlockData): string {
  const visibleBalances = data.accountBalances.filter(
    (summary) => summary.showBalance,
  );
  if (visibleBalances.length === 0) {
    return `<div class="mk-block mk-block-empty">表示対象の口座がありません。</div>`;
  }
  const rows = visibleBalances.map((summary) => {
    const accountColor = data.accountsById.get(summary.accountId)?.color;
    const color = sanitizeBlockColor(accountColor);
    const amountClass =
      summary.currentBalance < 0 ? "mk-val-expense" : "mk-val-normal";
    const lockTag = !summary.includeInSpendable
      ? ` <span class="mk-muted">(ロック)</span>`
      : "";
    return [
      `  <div class="mk-list-row">`,
      `    <span class="mk-list-label"><span class="mk-color-dot" style="background-color:${color}"></span>${escapeHtml(summary.accountName)}${lockTag}</span>`,
      `    <strong class="mk-list-amount ${amountClass}">${escapeHtml(formatYen(summary.currentBalance))}</strong>`,
      `  </div>`,
    ].join("\n");
  });
  const spendableRow =
    data.spendableBalance !== undefined &&
    data.spendableBalance !== data.totalAssets
      ? [
          `  <div class="mk-list-row mk-list-total"><span>使える残高</span><strong class="mk-val-income">${escapeHtml(formatYen(data.spendableBalance))}</strong></div>`,
        ]
      : [];
  return [
    `<div class="mk-block mk-block-balances">`,
    ...spendableRow,
    `  <div class="mk-list-row mk-list-total"><span>総資産</span><strong>${escapeHtml(formatYen(data.totalAssets))}</strong></div>`,
    ...rows,
    `</div>`,
  ].join("\n");
}

/** 組み込みブロック：最近の取引 */
function renderRecentTransactionsBlock(
  data: MarkdownBlockData,
  limit: number,
): string {
  const safeLimit = Math.max(1, Math.min(20, Math.trunc(limit)));
  const items = data.recentTransactions.slice(0, safeLimit);
  if (items.length === 0) {
    return `<div class="mk-block mk-block-empty">取引データはまだありません。</div>`;
  }
  const rows = items.map((tx) => {
    const title = tx.payee.trim() || tx.description.trim() || "取引";
    const accountName =
      tx.accountId === null
        ? "口座なし"
        : (data.accountsById.get(tx.accountId)?.name ?? "未設定");
    const subLabel =
      tx.type === "transfer"
        ? `${accountName} → ${tx.toAccountId === null ? "口座なし" : (data.accountsById.get(tx.toAccountId ?? "")?.name ?? "未設定")}`
        : `${accountName} / ${tx.categoryId ? (data.categoriesById.get(tx.categoryId)?.name ?? "未分類") : "未分類"}`;
    const signPrefixMap = {
      expense: "-",
      income: "+",
      transfer: "⇄",
    } as const;
    const amountClassMap = {
      expense: "mk-val-expense",
      income: "mk-val-income",
      transfer: "mk-val-transfer",
    } as const;
    const signPrefix = signPrefixMap[tx.type];
    const amountClass = amountClassMap[tx.type];
    return [
      `  <div class="mk-tx-row">`,
      `    <div class="mk-tx-meta">`,
      `      <div class="mk-tx-title">${escapeHtml(title)}</div>`,
      `      <div class="mk-muted mk-tx-sub">${escapeHtml(tx.date)} · ${escapeHtml(subLabel)}</div>`,
      `    </div>`,
      `    <strong class="mk-tx-amount ${amountClass}">${escapeHtml(signPrefix)}${escapeHtml(formatYen(tx.amount))}</strong>`,
      `  </div>`,
    ].join("\n");
  });
  return `<div class="mk-block mk-block-recent">\n${rows.join("\n")}\n</div>`;
}

/** 組み込みブロック：予算 */
function renderBudgetsBlock(data: MarkdownBlockData): string {
  if (data.budgetProgresses.length === 0) {
    return `<div class="mk-block mk-block-empty">${escapeHtml(data.yearMonth)} の予算はまだ設定されていません。</div>`;
  }
  const rows = data.budgetProgresses.map((prog) => {
    const label = prog.categoryId
      ? (data.categoriesById.get(prog.categoryId)?.name ?? "カテゴリ")
      : "月間全体予算";
    const pct = Math.max(0, Math.round(prog.usagePercent));
    const barPct = Math.min(100, pct);
    const overClass = prog.isOverBudget ? "is-over" : "";
    return [
      `  <div class="mk-budget-row ${overClass}">`,
      `    <div class="mk-cat-head">`,
      `      <span class="mk-cat-name">${escapeHtml(label)}</span>`,
      `      <span class="mk-cat-amount">${escapeHtml(formatYen(prog.spentAmount))} / ${escapeHtml(formatYen(prog.limitAmount))} <span class="mk-muted">(${pct}%)</span></span>`,
      `    </div>`,
      `    <div class="mk-bar-track"><div class="mk-bar-fill ${overClass}" style="width:${barPct}%"></div></div>`,
      `  </div>`,
    ].join("\n");
  });
  return `<div class="mk-block mk-block-budgets">\n${rows.join("\n")}\n</div>`;
}

/** 組み込みブロック：カレンダー */
function renderCalendarBlock(data: MarkdownBlockData): string {
  const match = /^(\d{4})-(\d{2})$/.exec(data.yearMonth);
  if (!match) {
    return `<div class="mk-block mk-block-empty">対象年月が不正です。</div>`;
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const firstDay = new Date(year, monthIndex, 1).getDay();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();

  const dailyMap = new Map<string, DailyCashflowSummary>();
  for (const item of data.dailyCashflows) {
    dailyMap.set(item.date, item);
  }

  const weekdays = ["日", "月", "火", "水", "木", "金", "土"];
  const cells: string[] = [];
  for (const dayName of weekdays) {
    cells.push(`    <div class="mk-cal-head">${dayName}</div>`);
  }
  for (let i = 0; i < firstDay; i++) {
    cells.push(`    <div class="mk-cal-cell is-empty"></div>`);
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const dateKey = `${match[1]}-${match[2]}-${String(day).padStart(2, "0")}`;
    const flow = dailyMap.get(dateKey);
    const incomeHtml =
      flow && flow.incomeTotal > 0
        ? `<span class="mk-cal-in">+${escapeHtml(Math.round(flow.incomeTotal).toLocaleString("ja-JP"))}</span>`
        : "";
    const expenseHtml =
      flow && flow.expenseTotal > 0
        ? `<span class="mk-cal-out">-${escapeHtml(Math.round(flow.expenseTotal).toLocaleString("ja-JP"))}</span>`
        : "";
    cells.push(
      `    <div class="mk-cal-cell"><span class="mk-cal-day">${day}</span>${incomeHtml}${expenseHtml}</div>`,
    );
  }

  return [
    `<div class="mk-block mk-block-calendar">`,
    `  <div class="mk-block-caption">${escapeHtml(data.yearMonth)} の日別収支</div>`,
    `  <div class="mk-cal-grid">`,
    ...cells,
    `  </div>`,
    `</div>`,
  ].join("\n");
}

/** `{{ブロック:...}}` / `{{block:...}}` ディレクティブを安全 HTML へ展開する */
function renderMarkdownBlockDirective(
  spec: string,
  options?: RenderMarkdownOptions,
): string {
  const normalized = spec.trim();
  const data = options?.blockData;
  if (!data) {
    return `<div class="mk-block mk-block-empty">[データ未接続: ${escapeHtml(normalized)}]</div>`;
  }

  const lower = normalized.toLowerCase();
  if (normalized === "今月の収支" || lower === "summary") {
    return renderSummaryBlock(data);
  }
  if (normalized === "カテゴリ別支出" || lower === "categories") {
    return renderCategoriesBlock(data);
  }
  if (normalized === "口座残高" || lower === "balances") {
    return renderBalancesBlock(data);
  }
  if (normalized === "予算" || lower === "budgets") {
    return renderBudgetsBlock(data);
  }
  if (normalized === "カレンダー" || lower === "calendar") {
    return renderCalendarBlock(data);
  }

  const recentMatch = RECENT_BLOCK_PATTERN.exec(normalized);
  if (recentMatch) {
    const rawCount = recentMatch[1] ? Number(recentMatch[1]) : 5;
    const clamped = Number.isFinite(rawCount)
      ? Math.max(1, Math.min(20, Math.trunc(rawCount)))
      : 5;
    return renderRecentTransactionsBlock(data, clamped);
  }

  return `<div class="mk-block mk-block-error">[不明なブロック: ${escapeHtml(normalized)}]</div>`;
}

/** HTML 特殊文字を完全にエスケープする */
function escapeHtml(raw: string): string {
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

/** サブパス配信環境を考慮してローカル相対リンク URL を解決する */
function resolveMarkdownRelativeUrl(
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

/** Markdown 文字列を XSS 安全な HTML 文字列へ変換する */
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

    const blockMatch = BLOCK_DIRECTIVE_PATTERN.exec(trimmed);
    if (blockMatch) {
      flushParagraph();
      flushList();
      htmlChunks.push(renderMarkdownBlockDirective(blockMatch[1]!, options));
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
      const level = headingMatch[1]!.length;
      const body = renderInlineMarkdown(escapeHtml(headingMatch[2]!), options);
      htmlChunks.push(`<h${level}>${body}</h${level}>`);
      continue;
    }

    const blockquoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (blockquoteMatch) {
      flushParagraph();
      flushList();
      const body = renderInlineMarkdown(
        escapeHtml(blockquoteMatch[1]!),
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
        `<li>${renderInlineMarkdown(escapeHtml(ulMatch[1]!), options)}</li>`,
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
        `<li>${renderInlineMarkdown(escapeHtml(olMatch[1]!), options)}</li>`,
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
