/**
 * オクトパスエナジー日本（Kraken GraphQL API）向けゼロ知識 CORS パススルー中継
 *
 * - 転送先 URL を `https://api.oejp-kraken.energy/v1/graphql/` のみにハードコード固定し、 任意 URL
 *   への転送（SSRF）を完全に遮断する。
 * - API キー・トークン・リクエスト/レスポンス本文のログ出力およびサーバー永続化は一切行わない。
 */

/** ハードコード固定された唯一の転送先エンドポイント */
export const OCTOPUS_GRAPHQL_UPSTREAM_URL =
  "https://api.oejp-kraken.energy/v1/graphql/";

/** リクエストボディの最大サイズ上限（256 KB） */
const MAX_BODY_BYTES = 256 * 1024;

interface PagesFunctionContext {
  request: Request;
}

/** メモリ圧迫を防ぐため、ストリーム単位で上限バイト数を検査しながらリクエスト本文を読み取る */
async function readRequestBytesWithLimit(
  request: Request,
  maxBytes: number,
): Promise<ArrayBuffer | null> {
  const declared = request.headers.get("Content-Length");
  if (declared !== null) {
    const len = Number(declared);
    if (Number.isFinite(len) && (len <= 0 || len > maxBytes)) {
      return null;
    }
  }
  if (!request.body) {
    return null;
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) {
    return null;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

function isAllowedCorsOrigin(origin: string, requestUrl: string): boolean {
  try {
    const requestOrigin = new URL(requestUrl).origin;
    if (origin === requestOrigin) {
      return true;
    }
    const parsedOrigin = new URL(origin);
    return (
      parsedOrigin.protocol === "http:" &&
      (parsedOrigin.hostname === "localhost" ||
        parsedOrigin.hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
}

function buildCorsHeaders(request: Request): Headers {
  const headers = new Headers();
  const origin = request.headers.get("Origin");
  headers.set("Vary", "Origin");
  if (origin && isAllowedCorsOrigin(origin, request.url)) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  headers.set("Access-Control-Max-Age", "600");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return headers;
}

function rejectDisallowedOriginIfPresent(request: Request): Response | null {
  const origin = request.headers.get("Origin");
  if (!origin || isAllowedCorsOrigin(origin, request.url)) {
    return null;
  }
  const headers = buildCorsHeaders(request);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(
    JSON.stringify({
      error: "許可されていない送信元オリジンからのリクエストです。",
    }),
    { status: 403, headers },
  );
}

/** プリフライト（OPTIONS）応答 */
export function onRequestOptions(context: PagesFunctionContext): Response {
  const originRejection = rejectDisallowedOriginIfPresent(context.request);
  if (originRejection) {
    return originRejection;
  }
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(context.request),
  });
}

/** GraphQL POST リクエストのみを固定エンドポイントへパススルー転送する */
export async function onRequestPost(
  context: PagesFunctionContext,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const { request } = context;
  const originRejection = rejectDisallowedOriginIfPresent(request);
  if (originRejection) {
    return originRejection;
  }
  const corsHeaders = buildCorsHeaders(request);

  const contentType = request.headers.get("Content-Type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    corsHeaders.set("Content-Type", "application/json; charset=utf-8");
    return new Response(
      JSON.stringify({
        error: "Content-Type には application/json を指定してください。",
      }),
      { status: 415, headers: corsHeaders },
    );
  }

  const rawBody = await readRequestBytesWithLimit(request, MAX_BODY_BYTES);
  if (rawBody === null) {
    corsHeaders.set("Content-Type", "application/json; charset=utf-8");
    return new Response(
      JSON.stringify({
        error: "リクエスト本文が空か、サイズ上限を超えています。",
      }),
      { status: 400, headers: corsHeaders },
    );
  }

  // 必要最小限のヘッダーのみ転送（Cookie 等の不要ヘッダーは転送しない）
  const upstreamHeaders = new Headers();
  upstreamHeaders.set("Content-Type", "application/json");
  upstreamHeaders.set("Accept", "application/json");
  const authHeader = request.headers.get("Authorization");
  if (authHeader) {
    upstreamHeaders.set("Authorization", authHeader);
  }

  try {
    const upstreamResponse = await fetcher(OCTOPUS_GRAPHQL_UPSTREAM_URL, {
      method: "POST",
      headers: upstreamHeaders,
      body: rawBody,
      redirect: "manual",
    });

    if (upstreamResponse.status >= 300 && upstreamResponse.status < 400) {
      corsHeaders.set("Content-Type", "application/json; charset=utf-8");
      return new Response(
        JSON.stringify({
          error: "上流 API からのリダイレクト応答を安全のため遮断しました。",
        }),
        { status: 502, headers: corsHeaders },
      );
    }

    const responseBody = await upstreamResponse.arrayBuffer();
    corsHeaders.set(
      "Content-Type",
      upstreamResponse.headers.get("Content-Type") ??
        "application/json; charset=utf-8",
    );

    return new Response(responseBody, {
      status: upstreamResponse.status,
      headers: corsHeaders,
    });
  } catch {
    corsHeaders.set("Content-Type", "application/json; charset=utf-8");
    return new Response(
      JSON.stringify({
        error: "オクトパスエナジー API への接続に失敗しました。",
      }),
      { status: 502, headers: corsHeaders },
    );
  }
}

/** POST / OPTIONS 以外の HTTP メソッドを拒否する */
export function onRequest(
  context: PagesFunctionContext,
  fetcher: typeof fetch = fetch,
): Response | Promise<Response> {
  if (context.request.method === "OPTIONS") {
    return onRequestOptions(context);
  }
  if (context.request.method === "POST") {
    return onRequestPost(context, fetcher);
  }
  const headers = buildCorsHeaders(context.request);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(
    JSON.stringify({ error: "許可されていない HTTP メソッドです。" }),
    { status: 405, headers },
  );
}
