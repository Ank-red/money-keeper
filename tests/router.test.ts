import { describe, expect, test } from "bun:test";
import {
  isRoutePathActive,
  normalizeBasePath,
  normalizeRoutePath,
  resolveRouteHref,
  stripBasePath,
} from "../src/core/router.ts";

describe("router: ベースパス・ルートパス正規化", () => {
  test("ベースパスを先頭・末尾スラッシュ付きに正規化する", () => {
    expect(normalizeBasePath("")).toBe("/");
    expect(normalizeBasePath("/")).toBe("/");
    expect(normalizeBasePath("money-keeper")).toBe("/money-keeper/");
    expect(normalizeBasePath("/money-keeper")).toBe("/money-keeper/");
    expect(normalizeBasePath("/money-keeper/")).toBe("/money-keeper/");
  });

  test("ルートパスの前後スラッシュを除去する", () => {
    expect(normalizeRoutePath("/")).toBe("");
    expect(normalizeRoutePath("/dashboard/")).toBe("dashboard");
    expect(normalizeRoutePath("settings")).toBe("settings");
  });

  test("pathname からベースパスを安全に除去できる", () => {
    expect(stripBasePath("/", "/")).toBe("");
    expect(stripBasePath("/", "/dashboard")).toBe("dashboard");
    expect(stripBasePath("/", "/settings/")).toBe("settings");
    expect(stripBasePath("/money-keeper/", "/money-keeper")).toBe("");
    expect(stripBasePath("/money-keeper/", "/money-keeper/")).toBe("");
    expect(stripBasePath("/money-keeper/", "/money-keeper/dashboard")).toBe(
      "dashboard",
    );
    expect(stripBasePath("/money-keeper/", "/money-keeper/about/")).toBe(
      "about",
    );
  });

  test("ベースパスを考慮した href パスを組み立てる", () => {
    expect(resolveRouteHref("/", "")).toBe("/");
    expect(resolveRouteHref("/", "/")).toBe("/");
    expect(resolveRouteHref("/", "dashboard")).toBe("/dashboard");
    expect(resolveRouteHref("/money-keeper/", "")).toBe("/money-keeper/");
    expect(resolveRouteHref("/money-keeper/", "dashboard")).toBe(
      "/money-keeper/dashboard",
    );
    expect(resolveRouteHref("/money-keeper/", "/settings/")).toBe(
      "/money-keeper/settings",
    );
  });

  test("アクティブパス判定がルート・サブパス双方で正しく機能する", () => {
    expect(isRoutePathActive("", "")).toBe(true);
    expect(isRoutePathActive("", "dashboard")).toBe(false);
    expect(isRoutePathActive("dashboard", "")).toBe(false);
    expect(isRoutePathActive("dashboard", "dashboard")).toBe(true);
    expect(isRoutePathActive("dashboard/detail", "dashboard")).toBe(true);
    expect(isRoutePathActive("dashboards", "dashboard")).toBe(false);
  });
});
