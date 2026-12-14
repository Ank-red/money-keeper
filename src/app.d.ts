/// <reference types="svelte" />
/// <reference types="vite/client" />

import type {} from "beercss";

/** アプリ内変更履歴のカテゴリ区分 */
export type AppChangelogCategory =
  "add" | "change" | "fix" | "remove" | "other";

/** アプリ内変更履歴の 1 コミット分エントリ */
export interface AppChangelogCommitEntry {
  hash: string;
  date: string;
  category: AppChangelogCategory;
  message: string;
  summary: string;
}

/** アプリ内変更履歴のリリース単位データ */
export interface AppChangelogRelease {
  version: string;
  date: string;
  commits: AppChangelogCommitEntry[];
}

/** アプリ内蔵 README ガイドの目次項目 */
export interface AppReadmeTocItem {
  level: 1 | 2 | 3 | 4;
  id: string;
  text: string;
}

declare global {
  const APP_TITLE: string;
  const APP_SHORT_TITLE: string;
  const APP_URL: string;
  const APP_PROVIDER: string;
  const APP_PROVIDER_URL: string;
  const APP_PROVIDER_TWITTER: string;
  const APP_VERSION: string;
  const APP_DESCRIPTION: string;
  const APP_REPOSITORY_URL: string;
  const APP_REPOSITORY_NAME: string;
  const APP_HOMEPAGE: string;
  const APP_AUTHOR_NAME: string;
  const APP_AUTHOR_URL: string;
  const APP_LICENSE: string;

  const __APP_TITLE__: string;
  const __APP_VERSION__: string;
  const __APP_HOMEPAGE__: string;
  const __APP_DESCRIPTION__: string;
  const __APP_AUTHOR_NAME__: string;
  const __APP_AUTHOR_URL__: string;
  const __APP_REPOSITORY_URL__: string;
  const __APP_LICENSE__: string;
  const __APP_CHANGELOG__: readonly AppChangelogRelease[];
  const __APP_README_HTML__: string;
  const __APP_README_TOC__: readonly AppReadmeTocItem[];
}
