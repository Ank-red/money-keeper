/**
 * 非実行ローカル明細メールパーサー（`.eml` / テキスト対応）
 *
 * 【セキュリティ不変条件】
 * - HTML パートは `DOMParser`・`innerHTML`・`<iframe>` 等を一切使用せず、
 *   純粋な文字列レベルのタグ除去とテキスト抽出のみを行う。
 * - OTP（ワンタイムパスワード）・セキュリティ警告・メルマガ・非決済メールは
 *   家計簿へ一切取り込まず、安全に破棄（`discarded` へ分類）する。
 */

import { normalizeCsvDate, parseCsvAmount } from "./importerCsv";
import type {
  ImporterAdapter,
  ImporterDiscardItem,
  ImporterResult,
} from "./importerTypes";
import type { RawEvent } from "./types";

/** メール取り込みオプション */
export interface EmailImportOptions {
  accountId?: string;
  now?: string;
}

/** 解析済み MIME メール構造 */
export interface ParsedEmailMessage {
  subject: string;
  from: string;
  dateHeader: string;
  messageId?: string;
  textBody: string;
  hadHtmlPart: boolean;
}

const HTML_ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  yen: "¥",
};

/**
 * HTML 文字列を一切 DOM 実行せず、安全にプレーンテキストへ変換する
 */
export function extractTextFromHtmlSafely(html: string): string {
  if (typeof html !== "string" || html.length === 0) {
    return "";
  }

  // script / style / head / noscript / template 等のブロックを中身ごと除去（未閉じタグ・未閉じコメント含む）
  let working = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<!--[\s\S]*$/g, " ")
    .replace(
      /<\s*(script|style|head|noscript|template|svg|iframe|object)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi,
      "\n",
    )
    .replace(
      /<\s*(?:script|style|head|noscript|template|svg|iframe|object)\b[^>]*>[\s\S]*$/gi,
      "\n",
    );

  // ブロック要素の終端・br・tr を改行に変換して明細行を保ちやすくする
  working = working
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/\s*(?:p|div|li|tr|h[1-6]|section|article|table)\s*>/gi, "\n")
    .replace(/<\/\s*(?:td|th)\s*>/gi, " ");

  // 残る HTML タグを全除去
  working = working.replace(/<[^>]+>/g, "");

  // HTML エンティティデコード
  working = working.replace(
    /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g,
    (full, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const cp = Number.parseInt(entity.slice(2), 16);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      }
      if (entity.startsWith("#")) {
        const cp = Number.parseInt(entity.slice(1), 10);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      }
      return HTML_ENTITY_MAP[entity.toLowerCase()] ?? full;
    },
  );

  return working
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeBase64ToBytes(base64Text: string): Uint8Array {
  const cleaned = base64Text.replace(/\s+/g, "");
  try {
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return new TextEncoder().encode(base64Text);
  }
}

function decodeQuotedPrintableToBytes(qpText: string): Uint8Array {
  const unfolded = qpText.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < unfolded.length; i++) {
    const ch = unfolded[i];
    if (ch === "=" && i + 2 < unfolded.length) {
      const hex = unfolded.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    out.push(unfolded.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}

function decodeBytesWithCharset(bytes: Uint8Array, charset?: string): string {
  const normalizedCharset = (charset ?? "utf-8").trim().toLowerCase();
  const candidates = [normalizedCharset, "utf-8", "shift_jis"];
  for (const label of candidates) {
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      // 次の文字コードへフォールバック
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/** RFC 2047 の encoded-word (`=?UTF-8?B?...?=`) を安全にデコードする */
export function decodeMimeHeaderValue(raw: string): string {
  return raw.replace(
    /=\?([^?]+)\?([BQbq])\?([^?]+)\?=/g,
    (_, charset: string, encoding: string, payload: string) => {
      const bytes =
        encoding.toUpperCase() === "B"
          ? decodeBase64ToBytes(payload)
          : decodeQuotedPrintableToBytes(payload.replace(/_/g, " "));
      return decodeBytesWithCharset(bytes, charset);
    },
  );
}

function parseHeadersAndBody(rawMessage: string): {
  headers: Map<string, string>;
  body: string;
} {
  const normalized = rawMessage.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const splitIdx = normalized.indexOf("\n\n");
  const headerBlock =
    splitIdx >= 0 ? normalized.slice(0, splitIdx) : normalized;
  const body = splitIdx >= 0 ? normalized.slice(splitIdx + 2) : "";

  const headers = new Map<string, string>();
  const lines = headerBlock.split("\n");
  let currentKey = "";
  let currentVal = "";

  const commit = () => {
    if (currentKey) {
      headers.set(
        currentKey.toLowerCase(),
        decodeMimeHeaderValue(currentVal.trim()),
      );
    }
  };

  for (const line of lines) {
    if (/^[ \t]/.test(line) && currentKey) {
      currentVal += ` ${line.trim()}`;
    } else {
      const colonIdx = line.indexOf(":");
      if (colonIdx > 0) {
        commit();
        currentKey = line.slice(0, colonIdx).trim();
        currentVal = line.slice(colonIdx + 1).trim();
      }
    }
  }
  commit();

  return { headers, body };
}

function decodePartBody(
  rawBody: string,
  transferEncoding?: string,
  charset?: string,
): string {
  const enc = (transferEncoding ?? "").trim().toLowerCase();
  if (enc === "base64") {
    return decodeBytesWithCharset(decodeBase64ToBytes(rawBody), charset);
  }
  if (enc === "quoted-printable") {
    return decodeBytesWithCharset(
      decodeQuotedPrintableToBytes(rawBody),
      charset,
    );
  }
  if (charset && charset.toLowerCase() !== "utf-8") {
    const bytes = new Uint8Array(rawBody.length);
    for (let i = 0; i < rawBody.length; i++) {
      bytes[i] = rawBody.charCodeAt(i) & 0xff;
    }
    return decodeBytesWithCharset(bytes, charset);
  }
  return rawBody;
}

function extractCharset(contentType: string): string | undefined {
  const match = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType);
  return match?.[1];
}

function extractBoundary(contentType: string): string | undefined {
  const match = /boundary\s*=\s*"?([^";\n]+)"?/i.exec(contentType);
  return match?.[1]?.trim();
}

function collectTextParts(
  rawPart: string,
  plainParts: string[],
  htmlParts: string[],
  depth: number = 0,
): void {
  if (depth > 8) {
    return;
  }
  const { headers, body } = parseHeadersAndBody(rawPart);
  const contentType = headers.get("content-type") ?? "text/plain";
  const lowerType = contentType.toLowerCase();

  if (lowerType.includes("multipart/")) {
    const boundary = extractBoundary(contentType);
    if (!boundary) {
      return;
    }
    const marker = `--${boundary}`;
    const segments = body.split(marker);
    for (let i = 1; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.startsWith("--")) {
        break;
      }
      const trimmedSeg = seg.replace(/^\n/, "");
      collectTextParts(trimmedSeg, plainParts, htmlParts, depth + 1);
    }
    return;
  }

  const decoded = decodePartBody(
    body,
    headers.get("content-transfer-encoding"),
    extractCharset(contentType),
  );

  if (lowerType.includes("text/html")) {
    htmlParts.push(extractTextFromHtmlSafely(decoded));
  } else if (lowerType.includes("text/plain") || !headers.has("content-type")) {
    plainParts.push(decoded.trim());
  }
}

/**
 * `.eml` またはプレーンテキストのメールをパースする（HTML は非実行テキスト抽出のみ）
 */
export function parseRawEmailMessage(rawInput: string): ParsedEmailMessage {
  const trimmed = rawInput.trim();
  const hasMailHeaders =
    /^(?:from|subject|date|content-type|mime-version|message-id|return-path|received):/im.test(
      trimmed.split(/\r?\n\r?\n/, 2)[0] ?? "",
    );

  if (!hasMailHeaders) {
    // 貼り付けられたメール本文のみ（HTML 混入時でも安全テキスト化）
    const looksLikeHtml =
      /<\/?\s*(?:html|body|div|table|p|script|style)\b/i.test(trimmed);
    return {
      subject: "",
      from: "",
      dateHeader: "",
      textBody: looksLikeHtml ? extractTextFromHtmlSafely(trimmed) : trimmed,
      hadHtmlPart: looksLikeHtml,
    };
  }

  const { headers } = parseHeadersAndBody(trimmed);
  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  collectTextParts(trimmed, plainParts, htmlParts);

  const combinedPlain = plainParts.filter((p) => p.length > 0).join("\n\n");
  const combinedHtml = htmlParts.filter((p) => p.length > 0).join("\n\n");

  return {
    subject: headers.get("subject") ?? "",
    from: headers.get("from") ?? "",
    dateHeader: headers.get("date") ?? "",
    messageId: headers.get("message-id"),
    textBody: combinedPlain || combinedHtml,
    hadHtmlPart: htmlParts.length > 0,
  };
}

// =============================================================================
// 誤転送メール自動破棄フィルタ＆明細抽出ロジック
// =============================================================================

const OTP_PATTERNS: readonly RegExp[] = [
  /ワンタイムパスワード/i,
  /認証コード/i,
  /確認コード/i,
  /パスコード/i,
  /セキュリティコード/i,
  /2段階認証|二段階認証|2要素認証|二要素認証/i,
  /\bone[-\s]?time\s+pass(?:word|code)\b/i,
  /\b(?:verification|confirmation|auth(?:entication)?|security)\s+code\b/i,
  /\bOTP\b/,
];

const SECURITY_ALERT_PATTERNS: readonly RegExp[] = [
  /不正アクセス|不審なログイン|新しい端末からのログイン|ログイン通知|サインイン通知/i,
  /パスワード.*(?:変更|再設定|リセット)|アカウントロック|本人確認のお願い/i,
  /\b(?:security\s+alert|suspicious\s+(?:login|activity)|new\s+sign-?in|password\s+reset)\b/i,
];

const NEWSLETTER_STRONG_PATTERNS: readonly RegExp[] = [
  /メールマガジン|メルマガ/i,
  /キャンペーン.*(?:実施|開催|エントリー|応募)|ポイント.*(?:山分け|進呈|増量|倍)/i,
  /期間限定セール|タイムセール|クーポン.*(?:配布|プレゼント|取得)/i,
  /配信停止|配信解除|メール配信設定の変更/i,
  /\b(?:unsubscribe|newsletter|promotional|special\s+offer)\b/i,
];

const BILLING_ANCHOR_PATTERNS: readonly RegExp[] = [
  /(?:ご利用金額|利用金額|お支払い金額|支払金額|決済金額|請求金額|お買上金額|合計金額|ご請求額|購入金額)/i,
  /(?:ご利用日時|ご利用日|利用日|決済日時|決済日|注文日|引き落とし日)/i,
  /(?:ご利用先|利用店舗|ご利用店|加盟店|店舗名|お支払い方法)/i,
  /(?:card\s+statement|payment\s+confirmation|receipt|total\s+amount|charged\s+amount)/i,
];

const REFUND_PATTERNS: readonly RegExp[] = [
  /返金|払い戻し|払戻|キャッシュバック|キャンセル分の返還|ご利用取消/i,
  /\b(?:refund|cashback|reversal)\b/i,
];

interface ExtractedBilling {
  occurredDate: string;
  amount: number;
  payee: string;
  description: string;
}

function normalizeEmailDateHeader(dateHeader: string): string | null {
  if (!dateHeader) {
    return null;
  }
  const timestamp = Date.parse(dateHeader);
  if (!Number.isFinite(timestamp)) {
    return null;
  }
  const d = new Date(timestamp);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function extractBillingDate(
  msg: ParsedEmailMessage,
  fallbackNow: string,
): string {
  const combined = `${msg.subject}\n${msg.textBody}`.normalize("NFKC");

  const labeledDateMatch =
    /(?:ご利用日時|ご利用日|利用日|決済日時|決済日|注文日|取引日)[:：\s]*(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?)/i.exec(
      combined,
    );
  if (labeledDateMatch) {
    const parsed = normalizeCsvDate(labeledDateMatch[1]);
    if (parsed) {
      return parsed;
    }
  }

  const anyDateMatch = /(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?)/.exec(combined);
  if (anyDateMatch) {
    const parsed = normalizeCsvDate(anyDateMatch[1]);
    if (parsed) {
      return parsed;
    }
  }

  return normalizeEmailDateHeader(msg.dateHeader) ?? fallbackNow.slice(0, 10);
}

function extractBillingAmount(text: string): number | null {
  const normalized = text.normalize("NFKC");

  const labeledPatterns: readonly RegExp[] = [
    /(?:ご利用金額|利用金額|お支払い金額|支払金額|決済金額|請求金額|ご請求額|合計金額|購入金額|お買上金額|Charged|Total|Amount)\s*[:：]?\s*([¥￥]?\s*[0-9,]+(?:\.[0-9]+)?\s*(?:円|JPY)?)/gi,
    /([¥￥]\s*[0-9,]+(?:\.[0-9]+)?)/g,
    /([0-9,]{2,}\s*(?:円|JPY))/g,
  ];

  for (const pattern of labeledPatterns) {
    for (const match of normalized.matchAll(pattern)) {
      const candidateRaw = match[1] ?? match[0];
      // 直近文脈がポイント・残高・上限の説明でないかチェック
      const idx = match.index ?? 0;
      const contextBefore = normalized.slice(Math.max(0, idx - 24), idx);
      if (
        /(?:残高|利用可能額|限度額|ポイント|相当|最大)/i.test(contextBefore)
      ) {
        continue;
      }
      const parsed = parseCsvAmount(candidateRaw.replace(/JPY/i, ""));
      if (parsed !== null && parsed > 0) {
        return parsed;
      }
    }
  }

  return null;
}

function extractPayee(msg: ParsedEmailMessage): string {
  const normalized = msg.textBody.normalize("NFKC");
  const labeledMatch =
    /(?:ご利用先|利用店舗名|利用店舗|ご利用店|加盟店|店舗名|お支払い先|Merchant|Store)\s*[:：]\s*([^\r\n]{1,64})/i.exec(
      normalized,
    );
  if (labeledMatch) {
    return labeledMatch[1].trim();
  }

  if (msg.from) {
    const displayNameMatch = /^"?([^"<]+)"?\s*</.exec(msg.from);
    if (displayNameMatch) {
      return displayNameMatch[1].trim();
    }
    return msg.from.split("@")[0]?.trim() || msg.from.trim();
  }

  if (msg.subject) {
    return msg.subject.slice(0, 48).trim();
  }

  return "メール明細";
}

function buildEmailExternalId(
  msg: ParsedEmailMessage,
  date: string,
  amount: number,
  payee: string,
): string {
  if (msg.messageId) {
    return `email:${msg.messageId}`;
  }
  const safeSubject = msg.subject
    .normalize("NFKC")
    .replace(/\s+/g, "_")
    .slice(0, 24);
  const safePayee = payee.normalize("NFKC").replace(/\s+/g, "_").slice(0, 24);
  return `email:${date}:${amount}:${safePayee}:${safeSubject}`;
}

/**
 * パース済みメールが決済明細かどうかを判定し、非決済メールを破棄または明細抽出を行う
 */
export function evaluateParsedEmail(
  msg: ParsedEmailMessage,
  now: string = new Date().toISOString(),
): { ok: true; billing: ExtractedBilling } | { ok: false; reason: string } {
  const fullText = `${msg.subject}\n${msg.textBody}`.normalize("NFKC");

  if (OTP_PATTERNS.some((re) => re.test(fullText))) {
    return {
      ok: false,
      reason: "OTP・認証コード通知メールのため安全に破棄しました。",
    };
  }

  if (SECURITY_ALERT_PATTERNS.some((re) => re.test(fullText))) {
    return {
      ok: false,
      reason: "セキュリティ警告・ログイン通知メールのため安全に破棄しました。",
    };
  }

  const hasBillingAnchor = BILLING_ANCHOR_PATTERNS.some((re) =>
    re.test(fullText),
  );
  const isNewsletter = NEWSLETTER_STRONG_PATTERNS.some((re) =>
    re.test(msg.subject || fullText),
  );

  // 明確な決済明細アンカーが無い状態でメルマガ/プロモーション特徴がある場合は破棄
  if (
    isNewsletter &&
    (!hasBillingAnchor ||
      /(?:メールマガジン|メルマガ|キャンペーン|タイムセール|ポイント.*山分け|クーポン)/i.test(
        msg.subject,
      ))
  ) {
    return {
      ok: false,
      reason: "メルマガ・キャンペーン案内等の非決済メールのため破棄しました。",
    };
  }

  if (
    !hasBillingAnchor &&
    NEWSLETTER_STRONG_PATTERNS.some((re) => re.test(fullText))
  ) {
    return {
      ok: false,
      reason: "配信停止リンクを含む非決済案内メールのため破棄しました。",
    };
  }

  const rawAmount = extractBillingAmount(fullText);
  if (rawAmount === null) {
    return {
      ok: false,
      reason: "決済金額や利用明細情報を検出できないため破棄しました。",
    };
  }

  const isRefund = REFUND_PATTERNS.some((re) => re.test(fullText));
  const signedAmount = isRefund ? Math.abs(rawAmount) : -Math.abs(rawAmount);
  const occurredDate = extractBillingDate(msg, now);
  const payee = extractPayee(msg);
  const description = msg.subject.trim() || `${payee}（メール明細）`;

  return {
    ok: true,
    billing: {
      occurredDate,
      amount: signedAmount,
      payee,
      description,
    },
  };
}

/** 非実行ローカル明細メールインポーターアダプター実装 */
export class EmailImporterAdapter implements ImporterAdapter<
  string | readonly string[],
  EmailImportOptions
> {
  readonly id = "email-importer";
  readonly name = "ローカル明細メールパーサー";
  readonly source = "email" as const;
  readonly description =
    "HTML を実行せずテキスト抽出のみを行い、OTP・警告・メルマガを自動破棄して利用明細を取り込みます。";

  parse(
    input: string | readonly string[],
    options: EmailImportOptions = {},
  ): ImporterResult {
    const now = options.now ?? new Date().toISOString();
    const rawMessages = typeof input === "string" ? [input] : input;
    const events: RawEvent[] = [];
    const discarded: ImporterDiscardItem[] = [];
    const warnings: string[] = [];

    for (let i = 0; i < rawMessages.length; i++) {
      const raw = rawMessages[i];
      if (!raw || raw.trim().length === 0) {
        continue;
      }

      const parsed = parseRawEmailMessage(raw);
      const evaluation = evaluateParsedEmail(parsed, now);

      if (!evaluation.ok) {
        discarded.push({
          reason: evaluation.reason,
          label: parsed.subject || `メール #${i + 1}`,
          snippet: parsed.textBody.slice(0, 80),
        });
        continue;
      }

      const { billing } = evaluation;
      const externalId = buildEmailExternalId(
        parsed,
        billing.occurredDate,
        billing.amount,
        billing.payee,
      );

      events.push({
        id: crypto.randomUUID(),
        source: this.source,
        externalId,
        importedAt: now,
        occurredDate: billing.occurredDate,
        amount: billing.amount,
        description: billing.description,
        payee: billing.payee,
        accountId: options.accountId,
        payload: {
          subject: parsed.subject,
          from: parsed.from,
          messageId: parsed.messageId,
          hadHtmlPart: parsed.hadHtmlPart,
        },
      });
    }

    return {
      source: this.source,
      adapterId: this.id,
      events,
      discarded,
      warnings,
    };
  }
}

/** 既定のローカルメール明細インポーターインスタンス */
export const emailImporter = new EmailImporterAdapter();
