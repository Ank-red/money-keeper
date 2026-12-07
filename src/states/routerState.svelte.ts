/**
 * ルーター現在パス状態管理・軽量 SPA ルータ（Svelte 5 Runes）
 *
 * `popstate` および `history.pushState` / `history.replaceState` に連動して
 * アクティブパスをリアクティブに同期し、ベースパス対応のナビゲーションと
 * リンクアクションを提供する。
 */

import {
  isRoutePathActive,
  normalizeBasePath,
  normalizeRoutePath,
  resolveRouteHref,
  stripBasePath,
} from "../core/router";

/** ナビゲーション時のオプション */
export interface NavigateOptions {
  /** `true` の場合は `history.replaceState` で履歴を置き換える */
  replace?: boolean;
  /** 遷移後にページ先頭へスクロールするか（既定: `true`） */
  scrollToTop?: boolean;
}

function getCurrentNormalizedPath(basePath: string): string {
  if (typeof window === "undefined") {
    return "";
  }
  return stripBasePath(basePath, window.location.pathname);
}

/** リアクティブルータ状態クラス */
class RouterState {
  currentPath = $state<string>("");
  private readonly basePath: string;
  private initialized = false;

  constructor(basePath: string = import.meta.env.BASE_URL ?? "/") {
    this.basePath = normalizeBasePath(basePath);
    this.currentPath = getCurrentNormalizedPath(this.basePath);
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
    this.currentPath = getCurrentNormalizedPath(this.basePath);
  }

  /** ベースパスを考慮した `href` 属性用パスを返す */
  resolveHref(targetPath: string): string {
    return resolveRouteHref(this.basePath, targetPath);
  }

  /**
   * 指定された相対ルートパスへ SPA 遷移する
   */
  navigate(targetPath: string, options: NavigateOptions = {}): void {
    if (typeof window === "undefined") {
      this.currentPath = normalizeRoutePath(targetPath);
      return;
    }

    const nextHref = this.resolveHref(targetPath);
    const currentFullPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (currentFullPath !== nextHref) {
      if (options.replace) {
        window.history.replaceState(null, "", nextHref);
      } else {
        window.history.pushState(null, "", nextHref);
      }
    }
    this.sync();

    if (options.scrollToTop !== false) {
      window.scrollTo({ top: 0, left: 0 });
    }
  }

  /**
   * 指定されたターゲットパスが現在のアクティブページかを判定する
   */
  isActive(targetPath: string): boolean {
    return isRoutePathActive(this.currentPath, targetPath);
  }
}

/** アプリ全体で共有するルータ状態インスタンス */
export const routerState = new RouterState();

/**
 * `<a>` 要素をベースパス対応の SPA リンクへ変換する Svelte アクション
 */
export function routeLink(
  node: HTMLAnchorElement,
  routePath?: string,
): { update: (nextPath?: string) => void; destroy: () => void } {
  const resolveTargetPath = (explicitPath?: string): string => {
    if (typeof explicitPath === "string") {
      return normalizeRoutePath(explicitPath);
    }
    const rawHref = node.getAttribute("href") ?? "";
    const resolvedBase = normalizeBasePath(import.meta.env.BASE_URL ?? "/");
    if (rawHref.startsWith(resolvedBase)) {
      return stripBasePath(resolvedBase, rawHref);
    }
    return normalizeRoutePath(rawHref);
  };

  let currentTargetPath = resolveTargetPath(routePath);
  node.setAttribute("href", routerState.resolveHref(currentTargetPath));

  const handleClick = (event: MouseEvent) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    const targetAttr = node.getAttribute("target");
    if (targetAttr && targetAttr !== "_self") {
      return;
    }

    if (node.hasAttribute("download")) {
      return;
    }

    event.preventDefault();
    routerState.navigate(currentTargetPath);
  };

  node.addEventListener("click", handleClick);

  return {
    update(nextPath?: string) {
      currentTargetPath = resolveTargetPath(nextPath);
      node.setAttribute("href", routerState.resolveHref(currentTargetPath));
    },
    destroy() {
      node.removeEventListener("click", handleClick);
    },
  };
}
