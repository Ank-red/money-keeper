import { describe, expect, test } from "bun:test";
import {
  OCTOPUS_GRAPHQL_UPSTREAM_URL,
  onRequest,
  onRequestPost,
} from "../functions/api/proxy/octopus";
import {
  aggregateHalfHourlyToDaily,
  octopusEnergyConnector,
  parseOctopusJsonFallback,
} from "../src/core/connectors/octopusEnergy";

describe("proxy: オクトパスエナジー ゼロ知識 CORS プロキシ", () => {
  test("転送先が公式 Kraken GraphQL URL にハードコード固定され、POST のみ転送する", async () => {
    let capturedUrl = "";
    let capturedAuth = "";
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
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

  test("JSON 以外の Content-Type は 415 で拒否する", async () => {
    const req = new Request("https://money-keeper.example/api/proxy/octopus", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "hello",
    });
    const res = await onRequestPost({ request: req });
    expect(res.status).toBe(415);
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
    expect(dataset.dailyUsages[0].totalKwh).toBe(4);
    expect(dataset.dailyUsages[0].estimatedYen).toBe(120);

    const directAgg = aggregateHalfHourlyToDaily(
      dataset.halfHourlyReadings,
      30,
    );
    expect(directAgg[1].totalKwh).toBe(3);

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
});
