/**
 * SPA ルーティング用の純粋なパス正規化・解決ユーティリティ
 */

/** ベースパス文字列を先頭・末尾スラッシュ付きに正規化する */
export function normalizeBasePath(basePath: string): string {
  const trimmed = basePath.trim();
  if (!trimmed || trimmed === "/") {
    return "/";
  }
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

/** 相対ルートパスから先頭・末尾のスラッシュを除去する */
export function normalizeRoutePath(path: string): string {
  return path.trim().replace(/^\/+|\/+$/g, "");
}

/** `window.location.pathname` からベースパスを除去して正規化ルートパスを返す */
export function stripBasePath(basePath: string, pathname: string): string {
  const normalizedBase = normalizeBasePath(basePath);
  let relative = pathname;
  if (normalizedBase !== "/") {
    const baseWithoutTrailing = normalizedBase.slice(0, -1);
    if (relative === baseWithoutTrailing) {
      return "";
    }
    if (relative.startsWith(normalizedBase)) {
      relative = relative.slice(normalizedBase.length);
    }
  }
  return normalizeRoutePath(relative);
}

/** ベースパスを考慮したリンク先パス（`href` 用）を組み立てる */
export function resolveRouteHref(basePath: string, targetPath: string): string {
  const normalizedBase = normalizeBasePath(basePath);
  const normalizedTarget = normalizeRoutePath(targetPath);
  if (!normalizedTarget) {
    return normalizedBase;
  }
  return `${normalizedBase}${normalizedTarget}`;
}

/** 指定されたターゲットパスが現在パスと一致（または配下）するかを判定する */
export function isRoutePathActive(
  currentPath: string,
  targetPath: string,
): boolean {
  const normalizedCurrent = normalizeRoutePath(currentPath);
  const normalizedTarget = normalizeRoutePath(targetPath);
  if (normalizedTarget === "") {
    return normalizedCurrent === "";
  }
  return (
    normalizedCurrent === normalizedTarget ||
    normalizedCurrent.startsWith(`${normalizedTarget}/`)
  );
}
