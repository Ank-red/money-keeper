import { describe, expect, test } from "bun:test";
import {
  OCTOPUS_GRAPHQL_UPSTREAM_URL,
  onRequest,
  onRequestOptions,
  onRequestPost,
} from "../functions/api/proxy/octopus.ts";
import {
  aggregateHalfHourlyToDaily,
  fetchOctopusEnergyDataset,
  formatOctopusAuthHeader,
  octopusEnergyConnector,
  parseOctopusJsonFallback,
} from "../src/core/connectorOctopusEnergy.ts";

function resolveFetchRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

describe("proxy: オクトパスエナジー ゼロ知識 CORS プロキシ", () => {
  test("転送先が公式 Kraken GraphQL URL にハードコード固定され、POST のみ転送する", async () => {
    let capturedUrl = "";
    let capturedAuth = "";
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = resolveFetchRequestUrl(input);
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get("Authorization") ?? "";
      return new Response(JSON.stringify({ data: { ok: true } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const req = new Request(
      "https://money-keeper.example/api/proxy/octopus?url=https://evil.example/ssrf",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "JWT test-token",
          Origin: "https://money-keeper.example",
        },
        body: JSON.stringify({ query: "{ __typename }" }),
      },
    );

    const res = await onRequestPost({ request: req }, mockFetch);
    expect(res.status).toBe(200);
    // クエリパラメータで任意 URL を渡されても常に固定 URL へ転送される
    expect(capturedUrl).toBe(OCTOPUS_GRAPHQL_UPSTREAM_URL);
    expect(capturedAuth).toBe("JWT test-token");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  test("GET メソッドは 405 Method Not Allowed で拒否する", async () => {
    const req = new Request("https://money-keeper.example/api/proxy/octopus", {
      method: "GET",
    });
    const res = await onRequest({ request: req });
    expect(res.status).toBe(405);
  });

  test("外部の第三者 Origin からのリクエストは CORS ヘッダーを反射せず 403 で遮断し、ローカル開発オリジンは許可する", async () => {
    const evilPost = new Request(
      "https://money-keeper.example/api/proxy/octopus",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example",
        },
        body: JSON.stringify({ query: "{ __typename }" }),
      },
    );
    const rejectedPost = await onRequestPost({ request: evilPost });
    expect(rejectedPost.status).toBe(403);
    expect(rejectedPost.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const evilOptions = new Request(
      "https://money-keeper.example/api/proxy/octopus",
      {
        method: "OPTIONS",
        headers: {
          Origin: "https://evil.example",
        },
      },
    );
    const rejectedOptions = onRequestOptions({ request: evilOptions });
    expect(rejectedOptions.status).toBe(403);
    expect(
      rejectedOptions.headers.get("Access-Control-Allow-Origin"),
    ).toBeNull();

    const localDevOptions = new Request(
      "https://money-keeper.example/api/proxy/octopus",
      {
        method: "OPTIONS",
        headers: {
          Origin: "http://localhost:3123",
        },
      },
    );
    const allowedOptions = onRequestOptions({ request: localDevOptions });
    expect(allowedOptions.status).toBe(204);
    expect(allowedOptions.headers.get("Access-Control-Allow-Origin")).toBe(
      "http://localhost:3123",
    );
  });

  test("JSON 以外の Content-Type は 415 で拒否する", async () => {
    const req = new Request("https://money-keeper.example/api/proxy/octopus", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "hello",
    });
    const res = await onRequestPost({ request: req });
    expect(res.status).toBe(415);
  });

  test("空ボディおよび 256KB 超過ボディは上流へ転送せず 400 で遮断する", async () => {
    let upstreamCalled = false;
    const mockFetch = (async () => {
      upstreamCalled = true;
      return new Response("{}");
    }) as unknown as typeof fetch;

    const emptyReq = new Request(
      "https://money-keeper.example/api/proxy/octopus",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "",
      },
    );
    const emptyRes = await onRequestPost({ request: emptyReq }, mockFetch);
    expect(emptyRes.status).toBe(400);

    const hugeReq = new Request(
      "https://money-keeper.example/api/proxy/octopus",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "x".repeat(256 * 1024 + 1),
      },
    );
    const hugeRes = await onRequestPost({ request: hugeReq }, mockFetch);
    expect(hugeRes.status).toBe(400);
    expect(upstreamCalled).toBe(false);
  });

  test("redirect: manual で転送し、上流の 3xx リダイレクト応答を HTTP 502 で遮断する", async () => {
    let capturedRedirect: RequestRedirect | undefined;
    const mockFetch = (async (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      capturedRedirect = init?.redirect;
      return new Response(null, {
        status: 302,
        headers: { Location: "https://evil.example/redirected" },
      });
    }) as typeof fetch;

    const req = new Request("https://money-keeper.example/api/proxy/octopus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "{ __typename }" }),
    });

    const res = await onRequestPost({ request: req }, mockFetch);
    expect(capturedRedirect).toBe("manual");
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe(
      "上流 API からのリダイレクト応答を安全のため遮断しました。",
    );
  });
});

describe("connectors: オクトパスエナジー コネクター", () => {
  test("30分値を日次集計し、JSON フォールバックから請求・概算 RawEvent を生成する", async () => {
    const sampleJson = JSON.stringify({
      accountNumber: "A-12345678",
      halfHourlyReadings: [
        {
          startAt: "2026-05-01T00:00:00+09:00",
          endAt: "2026-05-01T00:30:00+09:00",
          kwh: 1.5,
        },
        {
          startAt: "2026-05-01T00:30:00+09:00",
          endAt: "2026-05-01T01:00:00+09:00",
          kwh: 2.5,
        },
        {
          startAt: "2026-05-02T00:00:00+09:00",
          endAt: "2026-05-02T00:30:00+09:00",
          kwh: 3.0,
        },
      ],
      bills: [
        {
          id: "BILL-202605",
          issuedDate: "2026-05-10",
          fromDate: "2026-04-01",
          toDate: "2026-04-30",
          amountYen: 8420,
          description: "2026年4月分 電気料金",
        },
      ],
    });

    const dataset = parseOctopusJsonFallback(sampleJson, 30);
    expect(dataset.dailyUsages).toHaveLength(2);
    expect(dataset.dailyUsages[0]!.totalKwh).toBe(4);
    expect(dataset.dailyUsages[0]!.estimatedYen).toBe(120);

    const directAgg = aggregateHalfHourlyToDaily(
      dataset.halfHourlyReadings,
      30,
    );
    expect(directAgg[1]!.totalKwh).toBe(3);

    const result = await octopusEnergyConnector.parse(dataset, {
      accountId: "acc-bank-main",
      includeDailyEstimates: true,
      now: "2026-05-11T00:00:00.000Z",
    });

    // 請求 1 件 + 日次概算 2 件 = 3 件
    expect(result.events).toHaveLength(3);
    const billEv = result.events.find(
      (e) => e.externalId === "octopus:bill:A-12345678:BILL-202605",
    );
    expect(billEv).toBeDefined();
    expect(billEv?.amount).toBe(-8420);
    expect(billEv?.payload.categoryHint).toBe("水道・光熱・通信");
  });

  test("Authorization ヘッダーに JWT プレフィックスを重複なく付与し、請求クエリ失敗時も電力使用量を取得できる", async () => {
    expect(formatOctopusAuthHeader("raw-token")).toBe("JWT raw-token");
    expect(formatOctopusAuthHeader("JWT already-prefixed")).toBe(
      "JWT already-prefixed",
    );

    const capturedAuthHeaders: Array<string | null> = [];
    const mockFetch = (async (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const headers = new Headers(init?.headers);
      capturedAuthHeaders.push(headers.get("Authorization"));
      const bodyText = typeof init?.body === "string" ? init.body : "{}";
      const parsed = JSON.parse(bodyText) as {
        query?: string;
      };
      const query = parsed.query ?? "";

      if (query.includes("obtainKrakenToken")) {
        return new Response(
          JSON.stringify({
            data: { obtainKrakenToken: { token: "tok-xyz" } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (query.includes("FetchOctopusUsage")) {
        return new Response(
          JSON.stringify({
            data: {
              account: {
                number: "A-12345678",
                properties: [
                  {
                    electricitySupplyPoints: [
                      {
                        halfHourlyReadings: [
                          {
                            startAt: "2026-12-01T00:00:00+09:00",
                            endAt: "2026-12-01T00:30:00+09:00",
                            value: "2.5",
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      // 請求クエリは GraphQL エラーを返す
      return new Response(
        JSON.stringify({
          errors: [{ message: "bills field is not available" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const dataset = await fetchOctopusEnergyDataset(
      {
        accountNumber: "A-12345678",
        apiKey: "sk_live_test",
        unitPriceYenPerKwh: 30,
      },
      mockFetch,
    );

    // 1回目はトークン取得のため Authorization なし、2・3回目は JWT プレフィックス付き
    expect(capturedAuthHeaders).toEqual([null, "JWT tok-xyz", "JWT tok-xyz"]);
    expect(dataset.dailyUsages).toHaveLength(1);
    expect(dataset.dailyUsages[0]!.totalKwh).toBe(2.5);
    expect(dataset.bills).toHaveLength(0);
    expect(dataset.warnings?.length).toBe(1);
    expect(dataset.warnings?.[0]).toContain("請求データの取得をスキップ");
  });

  test("プロキシが HTML 応答を返した場合は分かりやすいエラーメッセージを返す", async () => {
    const mockFetch = (async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response("<!doctype html><html><body>Not Found</body></html>", {
        status: 404,
        headers: { "Content-Type": "text/html" },
      })) as typeof fetch;

    await expect(
      fetchOctopusEnergyDataset(
        {
          accountNumber: "A-12345678",
          apiKey: "sk_live_test",
        },
        mockFetch,
      ),
    ).rejects.toThrow("HTML を返しました");
  });
});
