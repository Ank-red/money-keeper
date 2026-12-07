/**
 * ルーター現在パス状態管理（Svelte 5 Runes）
 *
 * `popstate` および `history.pushState` / `history.replaceState` に連動して
 * アクティブパスをリアクティブに同期する。
 */

/** ベースパスを除去し先頭・末尾スラッシュを正規化した相対パスを取得する */
function resolveNormalizedPath(basePath: string): string {
  if (typeof window === "undefined") {
    return "";
  }
  const normalizedBase = basePath.endsWith("/") ? basePath : `${basePath}/`;
  let pathname = window.location.pathname;
  if (normalizedBase !== "/" && pathname.startsWith(normalizedBase)) {
    pathname = pathname.slice(normalizedBase.length);
  }
  return pathname.replace(/^\/+|\/+$/g, "");
}

/** リアクティブルータ状態クラス */
class RouterState {
  currentPath = $state<string>("");
  private readonly basePath: string;
  private initialized = false;

  constructor(basePath: string = import.meta.env.BASE_URL ?? "/") {
    this.basePath = basePath;
    this.currentPath = resolveNormalizedPath(this.basePath);
  }

  /**
   * ブラウザ履歴の遷移監視を開始する（重複呼び出し安全）
   */
  init(): () => void {
    if (typeof window === "undefined") {
      return () => {};
    }
    this.sync();
    if (this.initialized) {
      return () => {};
    }
    this.initialized = true;

    const handleChange = () => {
      this.sync();
    };

    const originalPushState = window.history.pushState.bind(window.history);
    const originalReplaceState = window.history.replaceState.bind(
      window.history,
    );

    window.history.pushState = (
      data: unknown,
      unused: string,
      url?: string | URL | null,
    ) => {
      originalPushState(data, unused, url);
      this.sync();
    };

    window.history.replaceState = (
      data: unknown,
      unused: string,
      url?: string | URL | null,
    ) => {
      originalReplaceState(data, unused, url);
      this.sync();
    };

    window.addEventListener("popstate", handleChange);

    return () => {
      window.removeEventListener("popstate", handleChange);
      window.history.pushState = originalPushState;
      window.history.replaceState = originalReplaceState;
      this.initialized = false;
    };
  }

  /** 現在の `window.location.pathname` をリアクティブ状態へ即時反映する */
  sync(): void {
    this.currentPath = resolveNormalizedPath(this.basePath);
  }

  /**
   * 指定されたターゲットパスが現在のアクティブページかを判定する
   */
  isActive(targetPath: string): boolean {
    const normalizedTarget = targetPath.replace(/^\/+|\/+$/g, "");
    if (normalizedTarget === "") {
      return this.currentPath === "";
    }
    return (
      this.currentPath === normalizedTarget ||
      this.currentPath.startsWith(`${normalizedTarget}/`)
    );
  }
}

/** アプリ全体で共有するルータ状態インスタンス */
export const routerState = new RouterState();
