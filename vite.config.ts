import { defineConfig, loadEnv } from "vite";
import { resolve } from "node:path";
import { svelte } from "@sveltejs/vite-plugin-svelte"
import { VitePWA } from "vite-plugin-pwa";
import packageJson from "./package.json";

export default defineConfig(({ mode }) => {
  process.env = { ...process.env, ...loadEnv(mode, process.cwd()) };

  const rawRepoUrl =
    typeof packageJson.repository === "string"
      ? packageJson.repository
      : (packageJson.repository?.url ?? "");
  const normalizedRepoUrl =
    rawRepoUrl.replace(/^git\+/, "").replace(/\.git$/, "") ||
    "https://github.com/Ank-red/machirun-driver";

  const appMeta: Record<string, string> = {
    APP_TITLE: packageJson.appTitle || "Machirun Driver",
    APP_VERSION: packageJson.version || "0.0.0",
    APP_HOMEPAGE: packageJson.homepage || normalizedRepoUrl,
    APP_DESCRIPTION: packageJson.description || "",
    APP_AUTHOR_NAME: packageJson.author?.name || "ANKRED",
    APP_AUTHOR_URL: packageJson.author?.url || "https://ank.red",
    APP_REPOSITORY_URL: normalizedRepoUrl,
    APP_LICENSE: packageJson.license || "GPL-3.0-only",
  };

  return {
    root: resolve(import.meta.dirname, "src"),
    publicDir: resolve(import.meta.dirname, "public"),
    define: {
      __APP_TITLE__: JSON.stringify(appMeta.APP_TITLE),
      __APP_VERSION__: JSON.stringify(appMeta.APP_VERSION),
      __APP_HOMEPAGE__: JSON.stringify(appMeta.APP_HOMEPAGE),
      __APP_DESCRIPTION__: JSON.stringify(appMeta.APP_DESCRIPTION),
      __APP_AUTHOR_NAME__: JSON.stringify(appMeta.APP_AUTHOR_NAME),
      __APP_AUTHOR_URL__: JSON.stringify(appMeta.APP_AUTHOR_URL),
      __APP_REPOSITORY_URL__: JSON.stringify(appMeta.APP_REPOSITORY_URL),
      __APP_LICENSE__: JSON.stringify(appMeta.APP_LICENSE),
    },
    base: process.env.GITHUB_PAGES
      ? `/${define.APP_REPOSITORY_NAME}/`
      : "/",
    build: {
      outDir: "../dist",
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
            html.replace(/{(.*?)}/g, (match, p1) =>
              define[p1] ?? match),
        },
      },
      svelte(),
      VitePWA({
        injectRegister: "inline",
        registerType: "autoUpdate",
        manifest: {
          name: define.APP_TITLE,
          short_name: define.APP_SHORT_TITLE,
          id: define.APP_REPOSITORY_NAME,
          description: define.APP_DESCRIPTION,
          orientation: "portrait",
          display: "standalone",
          start_url: "dashboard",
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
            }
          ],
          screenshots: [
            {
              "src": "pwa/screenshot_wide00.webp",
              "sizes": "1280x720",
              "type": "image/webp",
              "form_factor": "wide",
            },
            {
              "src": "pwa/screenshot_wide01.webp",
              "sizes": "1280x720",
              "type": "image/webp",
              "form_factor": "wide",
            },
            {
              "src": "pwa/screenshot_wide02.webp",
              "sizes": "1280x720",
              "type": "image/webp",
              "form_factor": "wide",
            },
            {
              "src": "pwa/screenshot_narrow00.webp",
              "sizes": "1138x2554",
              "type": "image/webp",
              "form_factor": "narrow",
              "platform": "android",
            },
            {
              "src": "pwa/screenshot_narrow01.webp",
              "sizes": "1138x2554",
              "type": "image/webp",
              "form_factor": "narrow",
              "platform": "android",
            },
            {
              "src": "pwa/screenshot_narrow02.webp",
              "sizes": "1138x2554",
              "type": "image/webp",
              "form_factor": "narrow",
              "platform": "android",
            },
            {
              "src": "pwa/screenshot_narrow03.webp",
              "sizes": "1138x2554",
              "type": "image/webp",
              "form_factor": "narrow",
              "platform": "android",
            },
          ],
          display_override: [
            "window-controls-overlay",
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
                  maxAgeSeconds: 60 * 60 * 24 * 365, // <== 365 days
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
                  maxAgeSeconds: 60 * 60 * 24 * 365 // <== 365 days
                },
                cacheableResponse: {
                  statuses: [0, 200]
                },
              }
            },
          ],
        },
      }),
    ],
    define: Object.fromEntries(
      Object.entries(define).map(([key, val]) => [key, JSON.stringify(val)])
    ),
  };
});

