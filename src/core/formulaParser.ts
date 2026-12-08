/**
 * 安全な再帰下降数式パーサー＆評価器
 *
 * `eval` / `new Function` および動的プロトタイプ参照を一切使用せず、
 * ホワイトリスト許可された四則演算・括弧・集計関数・変数参照のみを安全に評価する。
 */

/** 入力式文字列の最大長 */
export const MAX_FORMULA_LENGTH = 512;

/** トークン数の上限 */
export const MAX_FORMULA_TOKENS = 128;

/** 再帰下降パーサーの最大ネスト深さ */
export const MAX_FORMULA_DEPTH = 32;

/** 単一関数呼び出しの最大引数数 */
export const MAX_FUNCTION_ARGS = 32;

/** 数式評価の戻り値型 */
export type FormulaEvaluationResult =
  { ok: true; value: number } | { ok: false; error: string };

/** 許可済み関数名の一覧 */
export const ALLOWED_FORMULA_FUNCTIONS: readonly string[] = [
  "SUM",
  "AVG",
  "MIN",
  "MAX",
  "ABS",
  "ROUND",
  "FLOOR",
  "CEIL",
];

/** プロトタイプ汚染やコード注入で悪用されうる危険識別子 */
const FORBIDDEN_IDENTIFIERS = new Set<string>([
  "constructor",
  "__proto__",
  "prototype",
  "function",
  "eval",
  "globalthis",
  "window",
  "document",
  "self",
  "this",
  "process",
  "require",
  "import",
  "export",
  "alert",
  "fetch",
]);

type TokenType =
  | "number"
  | "ident"
  | "plus"
  | "minus"
  | "mul"
  | "div"
  | "mod"
  | "lparen"
  | "rparen"
  | "comma";

interface Token {
  type: TokenType;
  value: string;
  position: number;
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "　";
}

function isIdentifierStart(ch: string): boolean {
  // 英字・アンダースコア・非 ASCII 識別子（ひらがな・カタカナ・漢字等）を許可
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    ch === "_" ||
    ch.charCodeAt(0) >= 0x80
  );
}

function isIdentifierPart(ch: string): boolean {
  return isIdentifierStart(ch) || isDigit(ch);
}

/**
 * 数式文字列をトークン列へ分解する
 */
export function tokenizeFormula(formula: string): Token[] {
  if (typeof formula !== "string") {
    throw new Error("数式が文字列ではありません。");
  }
  const trimmed = formula.trim();
  if (trimmed.length === 0) {
    throw new Error("数式が空です。");
  }
  if (trimmed.length > MAX_FORMULA_LENGTH) {
    throw new Error(`数式が長すぎます（上限: ${MAX_FORMULA_LENGTH} 文字）。`);
  }

  const tokens: Token[] = [];
  let i = 0;

  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (isWhitespace(ch)) {
      i += 1;
      continue;
    }

    if (tokens.length >= MAX_FORMULA_TOKENS) {
      throw new Error(
        `数式のトークン数が上限（${MAX_FORMULA_TOKENS}）を超えています。`,
      );
    }

    if (isDigit(ch)) {
      const start = i;
      let hasDot = false;
      while (i < trimmed.length) {
        const cur = trimmed[i];
        if (isDigit(cur)) {
          i += 1;
        } else if (cur === "." && !hasDot) {
          hasDot = true;
          i += 1;
          if (i >= trimmed.length || !isDigit(trimmed[i])) {
            throw new Error(`小数点の記述が不正です（位置 ${start + 1}）。`);
          }
        } else {
          break;
        }
      }
      const numText = trimmed.slice(start, i);
      const parsed = Number(numText);
      if (!Number.isFinite(parsed)) {
        throw new Error(`数値リテラルが不正です: ${numText}`);
      }
      tokens.push({ type: "number", value: numText, position: start });
      continue;
    }

    if (isIdentifierStart(ch)) {
      const start = i;
      i += 1;
      while (i < trimmed.length && isIdentifierPart(trimmed[i])) {
        i += 1;
      }
      const ident = trimmed.slice(start, i);
      if (FORBIDDEN_IDENTIFIERS.has(ident.toLowerCase())) {
        throw new Error(`使用が禁止された識別子です: ${ident}`);
      }
      tokens.push({ type: "ident", value: ident, position: start });
      continue;
    }

    switch (ch) {
      case "+":
        tokens.push({ type: "plus", value: ch, position: i });
        i += 1;
        break;
      case "-":
        tokens.push({ type: "minus", value: ch, position: i });
        i += 1;
        break;
      case "*":
        tokens.push({ type: "mul", value: ch, position: i });
        i += 1;
        break;
      case "/":
        tokens.push({ type: "div", value: ch, position: i });
        i += 1;
        break;
      case "%":
        tokens.push({ type: "mod", value: ch, position: i });
        i += 1;
        break;
      case "(":
        tokens.push({ type: "lparen", value: ch, position: i });
        i += 1;
        break;
      case ")":
        tokens.push({ type: "rparen", value: ch, position: i });
        i += 1;
        break;
      case ",":
        tokens.push({ type: "comma", value: ch, position: i });
        i += 1;
        break;
      default:
        throw new Error(
          `数式に使用できない文字 '${ch}' が含まれています（位置 ${i + 1}）。`,
        );
    }
  }

  return tokens;
}

function toSafeVariableMap(
  variables?: ReadonlyMap<string, number> | Record<string, number>,
): Map<string, number> {
  const safeMap = new Map<string, number>();
  if (!variables) {
    return safeMap;
  }
  if (variables instanceof Map) {
    for (const [key, value] of variables.entries()) {
      if (
        typeof key === "string" &&
        !FORBIDDEN_IDENTIFIERS.has(key.toLowerCase()) &&
        typeof value === "number" &&
        Number.isFinite(value)
      ) {
        safeMap.set(key, value);
      }
    }
    return safeMap;
  }

  const record = variables as Record<string, number>;
  for (const key of Object.keys(record)) {
    if (
      Object.hasOwn(record, key) &&
      !FORBIDDEN_IDENTIFIERS.has(key.toLowerCase())
    ) {
      const value = record[key];
      if (typeof value === "number" && Number.isFinite(value)) {
        safeMap.set(key, value);
      }
    }
  }
  return safeMap;
}

function applyAllowedFunction(name: string, args: readonly number[]): number {
  const upper = name.toUpperCase();
  switch (upper) {
    case "SUM": {
      if (args.length === 0) {
        throw new Error("SUM 関数には少なくとも 1 つの引数が必要です。");
      }
      let total = 0;
      for (const arg of args) {
        total += arg;
      }
      return total;
    }
    case "AVG": {
      if (args.length === 0) {
        throw new Error("AVG 関数には少なくとも 1 つの引数が必要です。");
      }
      let total = 0;
      for (const arg of args) {
        total += arg;
      }
      return total / args.length;
    }
    case "MIN": {
      if (args.length === 0) {
        throw new Error("MIN 関数には少なくとも 1 つの引数が必要です。");
      }
      return Math.min(...args);
    }
    case "MAX": {
      if (args.length === 0) {
        throw new Error("MAX 関数には少なくとも 1 つの引数が必要です。");
      }
      return Math.max(...args);
    }
    case "ABS": {
      if (args.length !== 1) {
        throw new Error("ABS 関数は引数を 1 つだけ取ります。");
      }
      return Math.abs(args[0]);
    }
    case "ROUND": {
      if (args.length < 1 || args.length > 2) {
        throw new Error("ROUND 関数は 1〜2 個の引数を取ります。");
      }
      const value = args[0];
      if (!Number.isFinite(value)) {
        throw new Error("ROUND 関数の対象値が有限数値ではありません。");
      }
      const rawDigits = args.length === 2 ? args[1] : 0;
      if (
        !Number.isFinite(rawDigits) ||
        !Number.isInteger(rawDigits) ||
        rawDigits < 0 ||
        rawDigits > 6
      ) {
        throw new Error(
          "ROUND 関数の小数桁数は 0〜6 の整数で指定してください。",
        );
      }
      if (rawDigits === 0) {
        return Math.round(value);
      }
      // IEEE-754 倍精度浮動小数点では 2^53 以上の数値は小数部を持たないため乗算オーバーフローを回避する
      if (Math.abs(value) >= Number.MAX_SAFE_INTEGER) {
        return value;
      }
      const factor = 10 ** rawDigits;
      const scaled = value * factor;
      if (!Number.isFinite(scaled)) {
        throw new Error("ROUND 関数の計算が数値上限を超えました。");
      }
      const rounded = Math.round(scaled) / factor;
      if (!Number.isFinite(rounded)) {
        throw new Error("ROUND 関数の計算結果が有限数値になりませんでした。");
      }
      return rounded;
    }
    case "FLOOR": {
      if (args.length !== 1) {
        throw new Error("FLOOR 関数は引数を 1 つだけ取ります。");
      }
      return Math.floor(args[0]);
    }
    case "CEIL": {
      if (args.length !== 1) {
        throw new Error("CEIL 関数は引数を 1 つだけ取ります。");
      }
      return Math.ceil(args[0]);
    }
    default:
      throw new Error(`許可されていない関数です: ${name}`);
  }
}

class FormulaEvaluator {
  private readonly tokens: readonly Token[];
  private readonly variables: ReadonlyMap<string, number>;
  private index = 0;
  private depth = 0;

  constructor(
    tokens: readonly Token[],
    variables: ReadonlyMap<string, number>,
  ) {
    this.tokens = tokens;
    this.variables = variables;
  }

  evaluate(): number {
    const result = this.parseExpression();
    if (this.index < this.tokens.length) {
      const unexpected = this.tokens[this.index];
      throw new Error(
        `余分なトークン '${unexpected.value}' があります（位置 ${unexpected.position + 1}）。`,
      );
    }
    if (!Number.isFinite(result)) {
      throw new Error("計算結果が有限数値になりませんでした。");
    }
    return result;
  }

  private enterDepth(): void {
    this.depth += 1;
    if (this.depth > MAX_FORMULA_DEPTH) {
      throw new Error(
        `式のネストが深すぎます（最大深さ: ${MAX_FORMULA_DEPTH}）。`,
      );
    }
  }

  private leaveDepth(): void {
    this.depth -= 1;
  }

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private consume(): Token {
    const token = this.tokens[this.index];
    this.index += 1;
    return token;
  }

  private parseExpression(): number {
    let left = this.parseTerm();
    while (true) {
      const next = this.peek();
      if (!next || (next.type !== "plus" && next.type !== "minus")) {
        break;
      }
      this.consume();
      const right = this.parseTerm();
      left = next.type === "plus" ? left + right : left - right;
      if (!Number.isFinite(left)) {
        throw new Error("計算値が数値上限を超えました。");
      }
    }
    return left;
  }

  private parseTerm(): number {
    let left = this.parseUnary();
    while (true) {
      const next = this.peek();
      if (
        !next ||
        (next.type !== "mul" && next.type !== "div" && next.type !== "mod")
      ) {
        break;
      }
      this.consume();
      const right = this.parseUnary();
      if (next.type === "mul") {
        left *= right;
      } else if (next.type === "div") {
        if (right === 0) {
          throw new Error("ゼロ除算は実行できません。");
        }
        left /= right;
      } else {
        if (right === 0) {
          throw new Error("ゼロによる剰余計算は実行できません。");
        }
        left %= right;
      }
      if (!Number.isFinite(left)) {
        throw new Error("計算値が数値上限を超えました。");
      }
    }
    return left;
  }

  private parseUnary(): number {
    const next = this.peek();
    if (next && (next.type === "plus" || next.type === "minus")) {
      this.enterDepth();
      try {
        this.consume();
        const operand = this.parseUnary();
        return next.type === "minus" ? -operand : operand;
      } finally {
        this.leaveDepth();
      }
    }
    return this.parsePrimary();
  }

  private parsePrimary(): number {
    const token = this.peek();
    if (!token) {
      throw new Error("式の途中で入力が終了しました。");
    }

    if (token.type === "number") {
      this.consume();
      return Number(token.value);
    }

    if (token.type === "lparen") {
      this.enterDepth();
      try {
        this.consume();
        const value = this.parseExpression();
        const closing = this.peek();
        if (!closing || closing.type !== "rparen") {
          throw new Error("閉じ括弧 ')' が不足しています。");
        }
        this.consume();
        return value;
      } finally {
        this.leaveDepth();
      }
    }

    if (token.type === "ident") {
      this.consume();
      const afterIdent = this.peek();
      if (afterIdent && afterIdent.type === "lparen") {
        this.enterDepth();
        try {
          this.consume(); // '('
          const args: number[] = [];
          const maybeClose = this.peek();
          if (!maybeClose || maybeClose.type !== "rparen") {
            while (true) {
              if (args.length >= MAX_FUNCTION_ARGS) {
                throw new Error(
                  `関数 '${token.value}' の引数が上限（${MAX_FUNCTION_ARGS}）を超えています。`,
                );
              }
              args.push(this.parseExpression());
              const sep = this.peek();
              if (sep && sep.type === "comma") {
                this.consume();
                continue;
              }
              break;
            }
          }
          const closeParen = this.peek();
          if (!closeParen || closeParen.type !== "rparen") {
            throw new Error(
              `関数 '${token.value}' の閉じ括弧 ')' が不足しています。`,
            );
          }
          this.consume();
          return applyAllowedFunction(token.value, args);
        } finally {
          this.leaveDepth();
        }
      }

      if (!this.variables.has(token.value)) {
        throw new Error(`未定義の変数です: ${token.value}`);
      }
      return this.variables.get(token.value) as number;
    }

    throw new Error(
      `予期しないトークン '${token.value}' が現れました（位置 ${token.position + 1}）。`,
    );
  }
}

/**
 * 数式を安全にパース・評価する（絶対に例外を投げず結果オブジェクトを返す）
 */
export function evaluateFormula(
  formula: string,
  variables?: ReadonlyMap<string, number> | Record<string, number>,
): FormulaEvaluationResult {
  try {
    const tokens = tokenizeFormula(formula);
    const safeVars = toSafeVariableMap(variables);
    const evaluator = new FormulaEvaluator(tokens, safeVars);
    const value = evaluator.evaluate();
    return { ok: true, value };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "数式の評価に失敗しました。",
    };
  }
}
