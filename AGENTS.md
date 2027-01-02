# AGENTS.md — MoneyKeeper

## 1. 共通規約の参照

- `../ankred-handler-one/README/agents.md`（ローカル並列配置時のみ参照）
- `../ankred-handler-one/README/common.md`（ローカル並列配置時のみ参照）
- `../ankred-handler-one/README/web-svelte.md`（ローカル並列配置時のみ参照）

---

## 2. プロジェクト概要とディレクトリ構成

**MoneyKeeper** は、「お金を前に差し出す（forward）のを辞めよう」をコンセプトに、財務データを端末内で安全・自由に管理する個人向けローカルファースト家計簿 PWA です（Svelte 5 + TypeScript + Vite + Bun + Aquarim UI、ライセンス: `GPL-3.0-only`）。

- `README.md`: 利用者向け概要・使い方（アプリ内蔵ガイドの正本）
- `src/core/`: Svelte 非依存の純粋 TypeScript（`types.ts`, `db.ts`, `balance.ts`, `reconciler.ts`, `backup.ts`, `formulaParser.ts`, `pinLock.ts`, `markdown.ts`, `cssSanitizer.ts`, `changelog.ts`, `moneyKeeperIcons.ts`, `importer*.ts`, `connector*.ts`）
- `src/states/*.svelte.ts`: Svelte 5 Runes 状態層（`routerState.svelte.ts`, `ledgerState.svelte.ts`, `settingsState.svelte.ts`, `transactionDialogState.svelte.ts`）
- `src/components/`: 汎用 UI 部品（`BarHeader.svelte`, `DialogPinLock.svelte`, `DialogTransaction.svelte`, `FieldCategoryCreator.svelte`）
- `src/views/`: 画面単位ビューと専用サブコンポーネント（`Introduction.svelte`, `CustomPage.svelte`, `Timeline.svelte`, `Accounts.svelte`, `Import*.svelte`, `Settings*.svelte`, `About.svelte`, `NotFound.svelte`）

---

## 3. リポジトリ固有の境界制約・セキュリティ不変条件

- **ノイズ・消費誘導の排除**: 広告、レコメンド、ポイント誘導など、消費を促す UI を追加しないこと。
- **ローカルファースト＆ゼロ知識**: 財務データの正本は端末内の IndexedDB（Dexie v2）に置き、解析・集計・PIN ロック保護を端末内で完結させること。
- **`$state.snapshot()` と `BASE_URL` 互換**: `$state` Proxy を `structuredClone()` や Dexie へ渡す直前は必ず `$state.snapshot()` でプレーン値へ変換する。内部リンク・SPA ルーティングは `routerState` / `use:routeLink` 経由で解決し、ルート絶対パスをハードコードしない。
- **2 層データモデルと非破壊統合**: 外部・手動から取り込んだ「生ログ（`RawEvent`）」と家計簿上の「取引（`Transaction`）」を分離し、多段振替チェーンや重複明細は生ログを壊さず統合エンジン（`src/core/reconciler.ts`）側でまとめ、手動分割（`splitTransaction`）・再統合（`mergeTransactions`）も可能とすること。
- **疎結合なデータ取り込み**: 手動入力、CSV、明細メールパーサー、公開 API、IC カード（FeliCa / ICOCA）、OCR 等は共通の `RawEvent` を出力する `ImporterAdapter` / `DataConnector` 契約として実装すること。
- **誤転送メール・HTML の安全処理**: メール取り込み時は `DOMParser` / `innerHTML` / `<iframe>` を一切使わず文字列レベルのテキスト抽出のみ行い、OTP・セキュリティ警告・メルマガ等の非決済メールは自動破棄すること。
- **動的コード評価禁止・暗号・サニタイズ**:
  - 数式評価（`src/core/formulaParser.ts`）に `eval` / `new Function` / 動的プロパティアクセスを使わず、トークン数・式長・再帰深さ上限を設けること。
  - カスタム CSS（`src/core/cssSanitizer.ts`）は改行 `@import`・16進/非16進エスケープ・`image-set`・`expression(`・外部 `url(...)`・`</style` を遮断し、Markdown（`src/core/markdown.ts`）は生 HTML 無害化・危険スキーム・外部画像ビーコン遮断を行うこと。
  - PIN ロック（`src/core/pinLock.ts`）は Web Crypto `PBKDF2-HMAC-SHA-256`（16B ソルト・210,000 回反復・定数時間比較・試行回数ロックアウト・復元時本人確認・反復回数範囲検証）を維持すること。
- **環境ファイル境界**: `.env` / `.env.*` / `.dev.vars*` は Git 追跡せず、任意の公開メタ変数例のみ `.env.example` へ記載する。

---

## 4. 検証ゲート

- 整形・設定／CSS 自動ソート: `bun run fmt`
- 静的解析・型・フォーマット検査: `bun run check`
- 単体テスト: `bun test`
- 本番ビルド検証: `bun run build`
- UI 変更時はプレビューサーバーを起動し、`chrome-devtools` MCP で PC 幅（`1280×800`）・モバイル幅（`390×844`）・テーマ切替・主要操作・コンソールエラー 0 件を実測確認し、完了後にサーバープロセスを停止すること。
