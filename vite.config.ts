import { resolve } from "node:path";
import { createAppDefines, extractAppMeta } from "@ankred/toolkit-dev/vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import packageJson from "./package.json" with { type: "json" };

export default defineConfig(({ mode }) => {
  process.env = { ...process.env, ...loadEnv(mode, process.cwd()) };

  const baseMeta = extractAppMeta(packageJson, {
    APP_TITLE: packageJson.appTitle || "MoneyKeeper",
    APP_VERSION:
      (packageJson.version || "0.0.0") + (mode === "development" ? "-DEV" : ""),
  });

  const legacyMeta: Record<string, string> = {
    ...baseMeta,
    APP_SHORT_TITLE: process.env.VITE_APP_SHORT_TITLE || baseMeta.APP_TITLE,
    APP_URL: process.env.VITE_APP_URL || baseMeta.APP_HOMEPAGE,
    APP_PROVIDER: process.env.VITE_APP_PROVIDER || baseMeta.APP_AUTHOR_NAME,
    APP_PROVIDER_URL:
      process.env.VITE_APP_PROVIDER_URL || baseMeta.APP_AUTHOR_URL,
    APP_PROVIDER_TWITTER: process.env.VITE_APP_PROVIDER_TWITTER || "@_ankred",
  };

  const standardDefines = createAppDefines({
    packageJson,
    cwd: import.meta.dirname,
    includeChangelog: true,
    includeReadme: true,
    overrides: {
      APP_TITLE: baseMeta.APP_TITLE,
      APP_VERSION: baseMeta.APP_VERSION,
    },
  });

  const legacyDefines = Object.fromEntries(
    Object.entries(legacyMeta).map(([key, val]) => [key, JSON.stringify(val)]),
  );

  return {
    publicDir: resolve(import.meta.dirname, "public"),
    define: {
      ...standardDefines,
      ...legacyDefines,
    },
    base: "/",
    build: {
      outDir: "dist",
      emptyOutDir: true,
      copyPublicDir: true,
    },
    server: {
      port: 3123,
    },
    preview: {
      port: 3123,
    },
    plugins: [
      {
        name: "html-transform",
        transformIndexHtml: {
          order: "pre" as const,
          handler: (html: string): string =>
            html.replace(
              /\{(.*?)\}/g,
              (match, p1: string) => legacyMeta[p1] ?? match,
            ),
        },
      },
      svelte({
        configFile: resolve(import.meta.dirname, "svelte.config.ts"),
      }),
      VitePWA({
        injectRegister: "inline",
        registerType: "autoUpdate",
        manifest: {
          name: baseMeta.APP_TITLE,
          short_name: legacyMeta.APP_SHORT_TITLE,
          id: baseMeta.APP_REPOSITORY_NAME,
          description:
            "広告・消費誘導ゼロのローカルファースト家計簿 PWA。端末内で口座・取引・予算・データ取り込みを安全に管理できます。",
          orientation: "portrait",
          display: "standalone",
          display_override: ["window-controls-overlay", "standalone"],
          start_url: "./",
          lang: "ja",
          icons: [
            {
              src: "pwa/icon-maskable.webp",
              sizes: "512x512",
              purpose: "maskable",
              type: "image/webp",
            },
            {
              src: "pwa/icon.webp",
              sizes: "512x512",
              purpose: "any",
              type: "image/webp",
            },
            {
              src: "pwa/icon.png",
              sizes: "512x512",
              purpose: "any",
              type: "image/png",
            },
          ],
          screenshots: [
            {
              src: "pwa/screenshot_wide00.webp",
              sizes: "1280x720",
              type: "image/webp",
              form_factor: "wide",
              label: "ダッシュボード全体表示（デスクトップ）",
            },
            {
              src: "pwa/screenshot_wide01.webp",
              sizes: "1280x720",
              type: "image/webp",
              form_factor: "wide",
              label: "タイムラインと取引管理（デスクトップ）",
            },
            {
              src: "pwa/screenshot_wide02.webp",
              sizes: "1280x720",
              type: "image/webp",
              form_factor: "wide",
              label: "口座管理と残高一覧（デスクトップ）",
            },
            {
              src: "pwa/screenshot_narrow00.webp",
              sizes: "1138x2554",
              type: "image/webp",
              form_factor: "narrow",
              platform: "android",
              label: "ダッシュボード表示（モバイル）",
            },
            {
              src: "pwa/screenshot_narrow01.webp",
              sizes: "1138x2554",
              type: "image/webp",
              form_factor: "narrow",
              platform: "android",
              label: "タイムライン表示（モバイル）",
            },
            {
              src: "pwa/screenshot_narrow02.webp",
              sizes: "1138x2554",
              type: "image/webp",
              form_factor: "narrow",
              platform: "android",
              label: "取引追加とカテゴリ選択（モバイル）",
            },
            {
              src: "pwa/screenshot_narrow03.webp",
              sizes: "1138x2554",
              type: "image/webp",
              form_factor: "narrow",
              platform: "android",
              label: "設定とカスタマイズ（モバイル）",
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
        workbox: {
          clientsClaim: true,
          skipWaiting: true,
          inlineWorkboxRuntime: true,
          globPatterns: ["**/*.{js,css,html,svg,ico,png,webp,woff2}"],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: "CacheFirst",
              options: {
                cacheName: "google-fonts-cache",
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: "CacheFirst",
              options: {
                cacheName: "gstatic-fonts-cache",
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
      }),
    ],
  };
});
