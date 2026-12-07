# MoneyKeeper コーディング規約

本ドキュメントは、MoneyKeeper 固有の設計基準・ディレクトリ責務・セキュリティ実装規約を定めます。  
全プロジェクト共通のルールは [`../../ankred-handler-one/standards/common.md`](../../ankred-handler-one/standards/common.md) および [`../../ankred-handler-one/standards/stack-svelte-ts.md`](../../ankred-handler-one/standards/stack-svelte-ts.md) を参照してください。

---

## 1. ディレクトリ責務

- `src/core/`（Svelte 非依存・純粋 TypeScript）
  - `types.ts`: ドメインモデル・Dexie テーブル型・定数定義
  - `db.ts`: Dexie データベーススキーマ定義・マイグレーション・初期シード
  - `balance.ts`（旧 `balanceEngine.ts` は互換 re-export）: 残高計算・月次集計・予算消化率・日別集計・数式変数マップ構築
  - `reconciler.ts`: 振替チェーン統合・重複明細名寄せ・手動分割 (`splitTransaction`)・手動統合 (`mergeTransactions`)
  - `backup.ts`: 全テーブル JSON エクスポート＆バリデーション付きアトミック復元
  - `formulaParser.ts`: `eval` / `new Function` 非使用の再帰下降数式パーサー
  - `pinLock.ts`: Web Crypto API (`PBKDF2-HMAC-SHA-256`) による PIN ハッシュ生成・定数時間検証
  - `markdown.ts`: 生 HTML 無害化・URL 検証付き安全 Markdown レンダラー
  - `cssSanitizer.ts`: カスタム CSS の危険構文除去サニタイザ
  - `importers/`: `ImporterAdapter` 契約・CSV インポーター・非実行ローカルメール明細パーサー・将来アダプター予約型
- `src/states/*.svelte.ts`（Svelte 5 Runes 状態層）
  - `routerState.svelte.ts`: `import.meta.env.BASE_URL` 互換 SPA ルーター状態
  - `ledgerState.svelte.ts`: 口座・カテゴリ・取引・生ログ・予算・ウィジェット・カスタムページのリアクティブ状態と永続化
  - `settingsState.svelte.ts`: テーマ・動き軽減・カスタム CSS・メニューレイアウト・PIN ロック状態の管理
  - `transactionModal.svelte.ts`: グローバル取引登録・編集ダイアログ状態
- `src/components/`（汎用 UI パーツ）
  - `Header.svelte`, `ThemeModeChange.svelte`, `DialogTransaction.svelte`, `PinLockOverlay.svelte`, `widgets/DashboardCard.svelte`
- `src/views/`（画面単位ビューコンポーネント）
  - `IntroductionView.svelte`, `DashboardView.svelte`, `TimelineView.svelte`, `AccountsView.svelte`, `ImportView.svelte`, `CustomPageView.svelte`, `SettingsView.svelte`, `AboutView.svelte`, `NotFoundView.svelte`

---

## 2. TypeScript・Svelte 5 コーディング規約

- **Svelte 5 Runes**: `$state`, `$derived`, `$derived.by`, `$effect`, `$props` を使用する。Proxy オブジェクトを Dexie 等へ保存・複製する際は `$state.snapshot()` を用いる。
- **厳格な型安全性**: `any` への逃避や `// @ts-ignore` を禁止する。未知データ（JSON バックアップ、CSV 行、旧ストレージ）は `unknown` として受け取り、型ガードで検証する。
- **ネイティブダイアログ禁止**: `alert()` / `confirm()` / `prompt()` は使用せず、BeerCSS v5 の `<dialog>` またはインライン確認 UI を用いる。
- **`BASE_URL` 互換の維持**: 内部リンク・SPA ルーティングは必ず `routerState` / `use:routeLink` 経由で解決し、ハードコードされたルート絶対パス `/...` を書かない。

---

## 3. セキュリティ実装規約

1. **数式評価の完全隔離 (`formulaParser.ts`)**:
   - `eval`、`new Function`、動的プロパティアクセスを一切使用しない。
   - トークン数上限・式長上限・最大再帰深さ制限を必ず設け、未許可関数・危険識別子・ゼロ除算は例外送出やクラッシュではなくエラー結果として安全に返す。
2. **ローカルメール・HTML 非実行 (`emailImporter.ts`)**:
   - HTML メールのパースに `DOMParser`、`innerHTML`、動的 `<iframe` を使用しない。文字列レベルのタグ除去とテキスト抽出のみを行い、OTP・セキュリティ警告・メルマガは自動破棄する。
3. **Markdown・カスタム CSS の XSS 防止 (`markdown.ts`, `cssSanitizer.ts`)**:
   - Markdown 内の生 HTML はすべてエスケープし、`javascript:` / `vbscript:` / 危険な `data:` / プロトコル相対 URL (`//...`) を遮断する。
   - カスタム CSS は `@import` / `@charset` / `javascript:` / `expression(` / 外部 `url(...)` / `</style` を除去した上で `textContent` で注入する。
4. **暗号学的 PIN ロック (`pinLock.ts`)**:
   - Web Crypto API の `PBKDF2-HMAC-SHA-256`（16 バイトランダム salt、反復回数 `210_000`）と定数時間バイト比較を使用する。

---

## 4. 検証ゲート

変更のコミット前および完了報告前には、以下をすべて通過させること。

- `bun run check`（ローカル整形含む）または `bun run check:ci`（`svelte-check --tsconfig ./tsconfig.json --tsgo && bun check --no-script && bun fmt --check`）
- `bun test`
- `bun run build`
