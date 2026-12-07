/**
 * カスタム CSS サニタイザ
 *
 * ユーザー入力またはバックアップ復元された CSS から、外部通信・スクリプト実行・
 * HTML コンテキスト脱出を招く危険な構文を除去する。
 */

/** カスタム CSS の最大許容文字数 */
export const MAX_CUSTOM_CSS_LENGTH = 65_536;

/** サニタイズ処理の結果 */
export interface CssSanitizeResult {
  /** 無害化後の安全な CSS 文字列 */
  css: string;
  /** 危険パターンを除去した回数 */
  removedCount: number;
  /** ユーザー通知用の警告メッセージ一覧 */
  warnings: string[];
}

interface DangerousCssRule {
  pattern: RegExp;
  replacement: string;
  warning: string;
}

const CSS_COMMENT_PATTERN = /\/\*[\s\S]*?\*\//g;
const CSS_ESCAPE_PROBE_PATTERN = /\\[0-9a-fA-F]{1,6}\s?/g;

const DANGEROUS_RULES: readonly DangerousCssRule[] = [
  {
    pattern: /<\/?\s*(?:style|script|link|meta|iframe|object|embed)\b[^>]*>?/gi,
    replacement: "",
    warning: "HTML タグ（</style>, <script> 等）は安全のため除去されました。",
  },
  {
    pattern: /@(?:import|charset|namespace)\b[^;\n]*(?:;|$)/gi,
    replacement: "",
    warning:
      "@import / @charset / @namespace ルールは安全のため除去されました。",
  },
  {
    pattern: /expression\s*\((?:[^();{}]|\([^();{}]*\))*\)/gi,
    replacement: "none",
    warning: "expression(...) 構文は安全のため除去されました。",
  },
  {
    pattern: /-moz-binding\s*:[^;\n}]*(?:;|$)/gi,
    replacement: "",
    warning: "-moz-binding 指定は安全のため除去されました。",
  },
  {
    pattern: /behavior\s*:[^;\n}]*(?:;|$)/gi,
    replacement: "",
    warning: "behavior 指定は安全のため除去されました。",
  },
  {
    pattern: /(?:javascript|vbscript)\s*:/gi,
    replacement: "blocked:",
    warning: "javascript: / vbscript: スキームは安全のため無効化されました。",
  },
];

/** CSS コメントおよびバックスラッシュ難読化を解除した検査用文字列から `url(...)` を検査・除去する */
function sanitizeCssUrlCalls(
  input: string,
  warnings: Set<string>,
): { output: string; removed: number } {
  let removed = 0;
  const output = input.replace(/url\s*\(([^)]*)\)/gi, (full, rawInner) => {
    const cleaned = String(rawInner)
      .replace(/["'\s]/g, "")
      .replace(CSS_ESCAPE_PROBE_PATTERN, "")
      .toLowerCase();

    if (!cleaned) {
      return full;
    }

    // 外部への通信・プロトコル相対・SVG/HTML データ URI を遮断し、安全なフラグメント参照（#id）や安全なラスタ data URI のみ許可する
    const isFragmentOnly = cleaned.startsWith("#");
    const isSafeRasterDataUri =
      /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(
        cleaned,
      );

    if (isFragmentOnly || isSafeRasterDataUri) {
      return full;
    }

    removed += 1;
    warnings.add(
      "外部 URL または安全でない data URI を含む url(...) は除去されました。",
    );
    return "none";
  });

  return { output, removed };
}

/**
 * カスタム CSS 文字列をサニタイズする
 *
 * コメント内の隠蔽によるバイパスを防ぐため、先にコメントを除去した上で危険構文を検査・削除する。
 */
export function sanitizeCustomCss(rawCss: string): CssSanitizeResult {
  if (!rawCss || typeof rawCss !== "string") {
    return { css: "", removedCount: 0, warnings: [] };
  }

  const warnings = new Set<string>();
  let removedCount = 0;

  let working = rawCss.replace(/\0/g, "");
  if (working.length > MAX_CUSTOM_CSS_LENGTH) {
    working = working.slice(0, MAX_CUSTOM_CSS_LENGTH);
    removedCount += 1;
    warnings.add(
      `カスタム CSS が上限（${MAX_CUSTOM_CSS_LENGTH} 文字）を超えたため切り詰められました。`,
    );
  }

  // コメント除去による隠蔽（例: `@im/**/port` や `ja/**/vascript:`）対策
  working = working.replace(CSS_COMMENT_PATTERN, "");

  // バックスラッシュを用いたキーワード難読化（例: `\6a avascript:`）対策
  const decodedProbe = working.replace(
    /\\([0-9a-fA-F]{1,6})\s?/g,
    (_, hex: string) => {
      const codePoint = Number.parseInt(hex, 16);
      if (
        !Number.isFinite(codePoint) ||
        codePoint <= 0 ||
        codePoint > 0x10ffff
      ) {
        return "";
      }
      return String.fromCodePoint(codePoint);
    },
  );
  if (
    /(?:javascript|vbscript)\s*:|@import\b|expression\s*\(/i.test(
      decodedProbe,
    ) &&
    !/(?:javascript|vbscript)\s*:|@import\b|expression\s*\(/i.test(working)
  ) {
    removedCount += 1;
    warnings.add(
      "CSS エスケープによる危険構文の記述が検出されたため安全化されました。",
    );
    working = decodedProbe;
  }

  // HTML コメントや `<` 記号の残存を除去
  if (working.includes("<")) {
    const beforeLen = working.length;
    working = working.replace(/<!--|-->/g, "");
    for (const rule of DANGEROUS_RULES) {
      const matches = working.match(rule.pattern);
      if (matches && matches.length > 0) {
        removedCount += matches.length;
        warnings.add(rule.warning);
        working = working.replace(rule.pattern, rule.replacement);
      }
    }
    if (working.includes("<")) {
      working = working.replace(/</g, "");
      removedCount += 1;
      warnings.add("安全でない '<' 記号が除去されました。");
    }
    if (working.length !== beforeLen && removedCount === 0) {
      removedCount += 1;
    }
  } else {
    for (const rule of DANGEROUS_RULES) {
      const matches = working.match(rule.pattern);
      if (matches && matches.length > 0) {
        removedCount += matches.length;
        warnings.add(rule.warning);
        working = working.replace(rule.pattern, rule.replacement);
      }
    }
  }

  const urlResult = sanitizeCssUrlCalls(working, warnings);
  working = urlResult.output;
  removedCount += urlResult.removed;

  return {
    css: working.trim(),
    removedCount,
    warnings: Array.from(warnings),
  };
}
