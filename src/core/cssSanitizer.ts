/**
 * カスタム CSS サニタイザ
 *
 * ユーザー入力またはバックアップ復元された CSS から、外部通信・スクリプト実行・
 * HTML コンテキスト脱出を招く危険な構文を多段正規化の上で完全に除去する。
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

const CSS_CLOSED_COMMENT_PATTERN = /\/\*[\s\S]*?\*\//g;
const CSS_UNCLOSED_COMMENT_PATTERN = /\/\*[\s\S]*$/g;
const CSS_ESCAPE_TOKEN_PATTERN =
  /\\(?:\r\n|[\r\n\f]|([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|([\s\S]))/g;
const SAFE_FRAGMENT_URL_PATTERN = /^#[a-zA-Z0-9_-]+$/;
const SAFE_RASTER_DATA_URI_PATTERN =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i;
const DANGEROUS_PROBE_PATTERN =
  /@(?:import|charset|namespace)\b|expression\s*\(|-moz-binding\s*:|behavior\s*:|(?:javascript|vbscript)\s*:|(?:^|[^a-zA-Z0-9_-])(?:url|(?:-webkit-)?image-set)\s*\(|<|\/\*|<!--|-->/i;

const DANGEROUS_RULES: readonly DangerousCssRule[] = [
  {
    pattern: /<\/?\s*(?:style|script|link|meta|iframe|object|embed)\b[^>]*>?/gi,
    replacement: "",
    warning: "HTML タグ（</style>, <script> 等）は安全のため除去されました。",
  },
  {
    // 改行分断・引用符内セミコロン・終端セミコロン欠落を含むすべての @import / @charset / @namespace を除去
    pattern:
      /@(?:import|charset|namespace)\b(?:(?:"[^"]*"|'[^']*'|[^;{}])*)(?:;|(?=[{}])|$)/gi,
    replacement: "",
    warning:
      "@import / @charset / @namespace ルールは安全のため除去されました。",
  },
  {
    pattern:
      /-moz-binding\s*:(?:(?:"[^"]*"|'[^']*'|[^;{}])*)(?:;|(?=[{}])|$)/gi,
    replacement: "",
    warning: "-moz-binding 指定は安全のため除去されました。",
  },
  {
    pattern: /behavior\s*:(?:(?:"[^"]*"|'[^']*'|[^;{}])*)(?:;|(?=[{}])|$)/gi,
    replacement: "",
    warning: "behavior 指定は安全のため除去されました。",
  },
  {
    pattern: /(?:javascript|vbscript)\s*:/gi,
    replacement: "blocked:",
    warning: "javascript: / vbscript: スキームは安全のため無効化されました。",
  },
];

/**
 * CSS コメント（未閉じ含む）を完全に除去する
 */
function stripCssComments(input: string): string {
  return input
    .replace(CSS_CLOSED_COMMENT_PATTERN, "")
    .replace(CSS_UNCLOSED_COMMENT_PATTERN, "");
}

/**
 * CSS の全エスケープ表記（行継続・16 進エスケープ `\XXXXXX` + 任意空白/CRLF・非 16 進 `\x`）を正規化デコードする
 */
export function decodeCssEscapes(input: string): string {
  const withoutNull = input.replace(/\0/g, "");
  const withoutComments = stripCssComments(withoutNull);
  const decoded = withoutComments.replace(
    CSS_ESCAPE_TOKEN_PATTERN,
    (_full, hex?: string, escapedChar?: string) => {
      if (hex !== undefined) {
        const codePoint = Number.parseInt(hex, 16);
        if (
          !Number.isFinite(codePoint) ||
          codePoint <= 0 ||
          codePoint > 0x10ffff ||
          (codePoint >= 0xd800 && codePoint <= 0xdfff)
        ) {
          return "";
        }
        return String.fromCodePoint(codePoint);
      }
      if (escapedChar !== undefined) {
        return escapedChar;
      }
      // 行継続（\ + 改行）は文字を結合するため空文字へ展開
      return "";
    },
  );
  return stripCssComments(decoded);
}

/**
 * 括弧のネストおよび引用符を考慮しながら CSS 関数呼び出しを走査・置換する
 */
function replaceCssFunctionCalls(
  input: string,
  fnNamePattern: RegExp,
  replacer: (fullMatch: string, inner: string, fnName: string) => string,
): string {
  const flags = fnNamePattern.flags.includes("g")
    ? fnNamePattern.flags
    : `${fnNamePattern.flags}g`;
  const matcher = new RegExp(fnNamePattern.source, flags);

  let result = "";
  let cursor = 0;

  while (cursor < input.length) {
    matcher.lastIndex = cursor;
    const match = matcher.exec(input);
    if (!match) {
      result += input.slice(cursor);
      break;
    }

    const prefix = match[1] ?? "";
    const fnName = match[2] ?? "";
    const callStart = match.index + prefix.length;
    const openParenIdx = match.index + match[0].length - 1;

    result += input.slice(cursor, callStart);

    // 対応する閉じ括弧を引用符・ネスト対応で探索
    let depth = 1;
    let i = openParenIdx + 1;
    let quote: '"' | "'" | null = null;

    while (i < input.length && depth > 0) {
      const ch = input[i];
      if (quote) {
        if (ch === "\\" && i + 1 < input.length) {
          i += 2;
          continue;
        }
        if (ch === quote) {
          quote = null;
        }
      } else {
        if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === "(") {
          depth += 1;
        } else if (ch === ")") {
          depth -= 1;
          if (depth === 0) {
            break;
          }
        }
      }
      i += 1;
    }

    const callEnd = depth === 0 ? i + 1 : input.length;
    const fullCall = input.slice(callStart, callEnd);
    const inner =
      depth === 0
        ? input.slice(openParenIdx + 1, i)
        : input.slice(openParenIdx + 1);

    result += replacer(fullCall, inner, fnName);
    cursor = callEnd;
  }

  return result;
}

/** URL 候補文字列が安全なフラグメント参照または安全なラスタ data URI かを判定する */
function isSafeCssUrlValue(rawValue: string, allowFragment: boolean): boolean {
  const decoded = decodeCssEscapes(rawValue).trim();
  const unquoted = decoded.replace(/^["']|["']$/g, "").trim();
  const compact = unquoted.replace(/\s+/g, "");

  if (!compact) {
    return false;
  }
  if (allowFragment && SAFE_FRAGMENT_URL_PATTERN.test(compact)) {
    return true;
  }
  return SAFE_RASTER_DATA_URI_PATTERN.test(compact);
}

/** `expression(...)` を括弧ネスト対応で完全除去する */
function sanitizeCssExpressions(
  input: string,
  warnings: Set<string>,
): { output: string; removed: number } {
  let removed = 0;
  const output = replaceCssFunctionCalls(
    input,
    /(^|[^a-zA-Z0-9_-])(expression)\s*\(/gi,
    () => {
      removed += 1;
      warnings.add("expression(...) 構文は安全のため除去されました。");
      return "none";
    },
  );
  return { output, removed };
}

/** `image-set(...)` / `-webkit-image-set(...)` による外部 URL・危険スキームを完全遮断する */
function sanitizeCssImageSetCalls(
  input: string,
  warnings: Set<string>,
): { output: string; removed: number } {
  let removed = 0;
  const output = replaceCssFunctionCalls(
    input,
    /(^|[^a-zA-Z0-9_-])((?:-webkit-)?image-set)\s*\(/gi,
    (full, rawInner) => {
      // 未閉じ括弧は Fail-Closed で遮断
      if (!full.endsWith(")")) {
        removed += 1;
        warnings.add(
          "安全でない image-set(...) / -webkit-image-set(...) は除去されました。",
        );
        return "none";
      }

      const decodedInner = decodeCssEscapes(rawInner);
      if (/(?:javascript|vbscript)\s*:|(?:https?:)?\/\//i.test(decodedInner)) {
        removed += 1;
        warnings.add(
          "外部 URL または安全でないスキームを含む image-set(...) は除去されました。",
        );
        return "none";
      }

      // 内部の url(...) をすべて検証
      let hasUnsafeCandidate = false;
      const withoutUrls = replaceCssFunctionCalls(
        decodedInner,
        /(^|[^a-zA-Z0-9_-])(url)\s*\(/gi,
        (_uFull, uInner) => {
          if (!isSafeCssUrlValue(uInner, false)) {
            hasUnsafeCandidate = true;
          }
          return " ";
        },
      );

      if (hasUnsafeCandidate) {
        removed += 1;
        warnings.add(
          "外部 URL または安全でない data URI を含む image-set(...) は除去されました。",
        );
        return "none";
      }

      // type("image/...") 以外の文字列リテラルはすべてブラウザが画像 URL として通信するため検証する
      const withoutTypeFn = replaceCssFunctionCalls(
        withoutUrls,
        /(^|[^a-zA-Z0-9_-])(type)\s*\(/gi,
        (_tFull, tInner) => {
          const mime = tInner.trim().replace(/^["']|["']$/g, "");
          if (!/^image\/(?:png|jpeg|jpg|webp|gif|avif)$/i.test(mime)) {
            hasUnsafeCandidate = true;
          }
          return " ";
        },
      );

      const stringLiteralPattern = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'/g;
      for (const match of withoutTypeFn.matchAll(stringLiteralPattern)) {
        const literal = match[1] ?? match[2] ?? "";
        if (!isSafeCssUrlValue(literal, false)) {
          hasUnsafeCandidate = true;
          break;
        }
      }

      if (hasUnsafeCandidate) {
        removed += 1;
        warnings.add(
          "外部 URL または安全でない data URI を含む image-set(...) は除去されました。",
        );
        return "none";
      }

      return full;
    },
  );
  return { output, removed };
}

/** `url(...)` を括弧ネスト・エスケープ対応で検査・除去する */
function sanitizeCssUrlCalls(
  input: string,
  warnings: Set<string>,
): { output: string; removed: number } {
  let removed = 0;
  const output = replaceCssFunctionCalls(
    input,
    /(^|[^a-zA-Z0-9_-])(url)\s*\(/gi,
    (full, rawInner) => {
      if (!full.endsWith(")")) {
        removed += 1;
        warnings.add(
          "外部 URL または安全でない data URI を含む url(...) は除去されました。",
        );
        return "none";
      }
      const trimmed = decodeCssEscapes(rawInner)
        .replace(/["'\s]/g, "")
        .trim();
      if (!trimmed) {
        return full;
      }
      if (isSafeCssUrlValue(rawInner, true)) {
        return full;
      }

      removed += 1;
      warnings.add(
        "外部 URL または安全でない data URI を含む url(...) は除去されました。",
      );
      return "none";
    },
  );

  return { output, removed };
}

/** 単一パスの危険構文サニタイズを実行する */
function runSanitizePass(
  input: string,
  warnings: Set<string>,
): { output: string; removed: number } {
  let working = stripCssComments(input);
  let removed = 0;

  if (working.includes("<")) {
    const beforeHtmlComment = working;
    working = working.replace(/<!--|-->/g, "");
    if (working !== beforeHtmlComment) {
      removed += 1;
      warnings.add(
        "HTML コメント記法（<!-- / -->）は安全のため除去されました。",
      );
    }
  }

  for (const rule of DANGEROUS_RULES) {
    const matches = working.match(rule.pattern);
    if (matches && matches.length > 0) {
      removed += matches.length;
      warnings.add(rule.warning);
      working = working.replace(rule.pattern, rule.replacement);
    }
  }

  const exprResult = sanitizeCssExpressions(working, warnings);
  working = exprResult.output;
  removed += exprResult.removed;

  const imageSetResult = sanitizeCssImageSetCalls(working, warnings);
  working = imageSetResult.output;
  removed += imageSetResult.removed;

  const urlResult = sanitizeCssUrlCalls(working, warnings);
  working = urlResult.output;
  removed += urlResult.removed;

  if (working.includes("<")) {
    working = working.replace(/</g, "");
    removed += 1;
    warnings.add("安全でない '<' 記号が除去されました。");
  }

  return { output: working, removed };
}

/**
 * カスタム CSS 文字列をサニタイズする
 *
 * 1. NULL 文字・未閉じを含む CSS コメントを除去する。
 * 2. 16 進エスケープおよび非 16 進バックスラッシュエスケープを常に正規化検査し、
 *    平文ダミー混在によるデコード検査回避を完全に封鎖する。
 * 3. `@import` / `@charset` / `@namespace`（改行分断含む）・`expression(...)`・
 *    `behavior:`・`-moz-binding:`・`url(...)`・`image-set(...)` / `-webkit-image-set(...)` を
 *    不動点に達するまで反復除去する。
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

  // コメント除去（未閉じコメント含む）
  const beforeUnclosedStrip = working.replace(CSS_CLOSED_COMMENT_PATTERN, "");
  working = stripCssComments(working);
  if (working !== beforeUnclosedStrip) {
    removedCount += 1;
    warnings.add("未閉じの CSS コメントが安全のため除去されました。");
  }

  // バックスラッシュを含む場合は、平文ダミーの有無に関わらず常にデコード正規化文字列を検査する
  if (working.includes("\\")) {
    const decoded = decodeCssEscapes(working);
    if (decoded !== working && DANGEROUS_PROBE_PATTERN.test(decoded)) {
      removedCount += 1;
      warnings.add(
        "CSS エスケープによる危険構文の記述が検出されたため正規化・安全化されました。",
      );
      working = decoded;
    }
  }

  // 不動点に達するまで反復サニタイズ（最大 5 回）
  for (let pass = 0; pass < 5; pass++) {
    const res = runSanitizePass(working, warnings);
    working = res.output;
    removedCount += res.removed;

    // 除去後に新たにエスケープ経由の危険構文が顕在化していないか再検証
    if (working.includes("\\")) {
      const redecoded = decodeCssEscapes(working);
      if (redecoded !== working && DANGEROUS_PROBE_PATTERN.test(redecoded)) {
        removedCount += 1;
        warnings.add(
          "CSS エスケープによる危険構文の記述が検出されたため正規化・安全化されました。",
        );
        working = redecoded;
        continue;
      }
    }

    if (res.removed === 0) {
      break;
    }
  }

  return {
    css: working.trim(),
    removedCount,
    warnings: Array.from(warnings),
  };
}
