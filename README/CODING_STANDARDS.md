# MoneyKeeper コーディング規約

本ドキュメントは、MoneyKeeper 固有の設計基準・ディレクトリ責務・セキュリティ実装規約を定めます。  
全プロジェクト共通のルールは `../ankred-handler-one/standards/common.md` および `../ankred-handler-one/standards/stack-svelte-ts.md`（いずれもローカル並列配置時のみ参照）を参照してください。開発コマンドや PR・リリース運用手順は [`DEVELOPMENT.md`](./DEVELOPMENT.md) を参照してください。

---

## 1. ディレクトリ責務

- `src/core/`（Svelte 非依存・純粋 TypeScript）
  - `types.ts`: ドメインモデル・Dexie テーブル型・定数定義
  - `db.ts`: Dexie データベーススキーマ定義・マイグレーション・初期シード
  - `balance.ts`: 残高計算・月次集計・予算消化率・日別集計・数式変数マップ構築
  - `reconciler.ts`: 振替チェーン統合・重複明細名寄せ・手動分割 (`splitTransaction`)・手動統合 (`mergeTransactions`)
  - `backup.ts`: 全テーブル JSON エクスポート＆バリデーション付きアトミック復元
  - `formulaParser.ts`: `eval` / `new Function` 非使用の再帰下降数式パーサー
  - `pinLock.ts`: Web Crypto API (`PBKDF2-HMAC-SHA-256`) による PIN ハッシュ生成・定数時間検証・ロックアウト保護
  - `markdown.ts`: 生 HTML 無害化・URL 検証・外部画像ビーコン抑止付き安全 Markdown レンダラー
  - `cssSanitizer.ts`: カスタム CSS の危険構文除去サニタイザ
  - `importer*.ts` / `connector*.ts`: `ImporterAdapter` / `DataConnector` 契約・CSV インポーター・非実行ローカルメール明細パーサー・外部データ連携コネクター群
  - E2EE 財務サマリー契約（`ankred-e2ee-summary-v1`）: `ank.red` 共通パスキー（WebAuthn PRF）＋ AES-256-GCM 端末内暗号化モジュール
- `src/states/*.svelte.ts`（Svelte 5 Runes 状態層）
  - `routerState.svelte.ts`: `import.meta.env.BASE_URL` 互換 SPA ルーター状態
  - `ledgerState.svelte.ts`: 口座・カテゴリ・取引・生ログ・予算・カスタムページのリアクティブ状態と永続化
  - `settingsState.svelte.ts`: テーマ・動き軽減・カスタム CSS・3 系統メニューレイアウト（下タブバー・左ドロワー・右ドロワー）・PIN ロック状態の管理
  - `transactionDialogState.svelte.ts`: グローバル取引登録・編集ダイアログ状態
- `src/components/`（複数画面・アプリ枠で再利用される汎用 UI パーツ）
  - `BarHeader.svelte`, `DialogPinLock.svelte`, `DialogTransaction.svelte`, `FieldCategoryCreator.svelte`, `FieldThemeToggle.svelte`
- `src/views/`（画面単位ビューと各画面専用サブコンポーネント）
  - `Introduction.svelte`, `CustomPage.svelte`, `Timeline.svelte`, `Accounts.svelte`, `Import.svelte`, `Import*Panel.svelte`, `Settings.svelte`, `Settings*Section.svelte`, `About.svelte`, `NotFound.svelte`

---

## 2. TypeScript・Svelte 5・UI コーディング規約

- **Svelte 5 Runes と `$state.snapshot()` 必須化**: `$state`, `$derived`, `$derived.by`, `$effect`, `$props` を使用する。`$state` Proxy オブジェクト・配列を `structuredClone()` や Dexie（IndexedDB）へ渡す直前は必ず `$state.snapshot()` でプレーン値へ変換し、`DataCloneError` を防ぐ。
- **Bun ランタイム固定（`bun --bun`）**: フロントエンドの Vite / `svelte-check` 実行は `bun --bun` 経由（`package.json` スクリプト準拠）で行い、外部の Linter / Formatter（ESLint / Biome / Prettier 等）は導入しない。
- **厳格な型安全性**: `any` への逃避や `// @ts-ignore` を禁止する。未知データ（JSON バックアップ、CSV 行、旧ストレージ、E2EE エンベロープ）は `unknown` として受け取り、型ガードと数値上限・整合性チェックで検証する。
- **ネイティブダイアログ禁止**: `alert()` / `confirm()` / `prompt()` は使用せず、BeerCSS v5 の `<dialog>` またはインライン確認 UI を用いる。
- **`BASE_URL` 互換の維持**: 内部リンク・SPA ルーティングは必ず `routerState` / `use:routeLink` 経由で解決し、ハードコードされたルート絶対パス `/...` を書かない。
- **BeerCSS v5 ＆ A11y 規約**:
  - `<select>` には `.field.suffix` と `<i>arrow_drop_down</i>` を付与し、装飾アイコン `<i>` には `aria-hidden="true"` を付ける。
  - アイコン単独ボタンや一覧チェックボックスには明確な `aria-label` を付与し、モーダル／ロック画面ではキーボードフォーカス管理を行う。
  - ドラッグ並び替え等のアニメーション時間は `reducedMotion` 設定と連動させる。
- **環境変数・ファイル管理**: `.env` / `.env.*` / `.dev.vars*` は `.gitignore` で除外し、公開メタ変数のテンプレートのみ `.env.example` に配置する。

---

## 3. セキュリティ実装規約

1. **数式評価の完全隔離 (`formulaParser.ts`)**:
   - `eval`、`new Function`、動的プロパティアクセスを一切使用しない。
   - トークン数上限・式長上限・最大再帰深さ制限および数値オーバーフロー防御を必ず設け、未許可関数・危険識別子・ゼロ除算は例外送出やクラッシュではなくエラー結果として安全に返す。
2. **ローカルメール・HTML 非実行 (`importerEmail.ts`)**:
   - HTML メールのパースに `DOMParser`、`innerHTML`、動的 `<iframe>` を使用しない。文字列レベルのタグ除去とテキスト抽出のみを行い、OTP・セキュリティ警告・メルマガは自動破棄する。
3. **Markdown・カスタム CSS の XSS ＆ 外部通信防止 (`markdown.ts`, `cssSanitizer.ts`)**:
   - Markdown 内の生 HTML はすべてエスケープし、`javascript:` / `vbscript:` / 危険な `data:` / プロトコル相対 URL (`//...`) および外部画像ビーコンを遮断する。
   - カスタム CSS は改行分断 `@import`・16進/非16進エスケープ難読化・`image-set(...)`・`@charset`・`javascript:`・`expression(`・外部 `url(...)`・`</style` を除去した上で `textContent` で注入する。
4. **暗号学的 PIN ロック ＆ バックアップ保護 (`pinLock.ts`, `backup.ts`)**:
   - Web Crypto API の `PBKDF2-HMAC-SHA-256`（16 バイトランダム salt、反復回数 `210_000`）と定数時間バイト比較を使用する。
   - 連続誤入力に対する試行制限・ロックアウト、PIN 設定中のバックアップ復元時本人確認、復元データの `pinIterations` 範囲検証・金額上限検証・ファイルサイズ上限検証を必須とする。
5. **ゼロ知識 E2EE 財務サマリー契約 (`ankred-e2ee-summary-v1`)**:
   - `ank.red` 共通パスキー（WebAuthn PRF）から端末内で導出した鍵と Web Crypto `AES-256-GCM`（ランダム 96-bit IV）でサマリーのみを暗号化し、鍵素材や生明細を外部へ送信しない。

---

## 4. 検証ゲート・PR 運用

変更のコミット前および PR 提出前には、以下をすべてエラー・警告ゼロで通過させること。

- 静的検証・フォーマット確認: `bun run check`（ローカル整形含む）または `bun run check:ci`（`bun --bun svelte-check` ＋ `bun check --no-script` ＋ `bun fmt --check`）
- ユニットテスト: `bun test`
- 本番ビルド: `bun run build`（`bun --bun vite build`）
- **UI 変更時のブラウザ実測検収**: `chrome-devtools` MCP（`bunx` 構成・直列実行）で PC 幅（`1280×800`）・モバイル幅（`390×844`）のレイアウト崩れ・テーマ切替・主要操作・コンソールエラー 0 件を確認し、終了後にプレビューサーバーを停止する。
- **PR・Worktree 原則**: `prime` への直コミット・直 push を禁止し、`.worktrees/<branch>` による物理分離と `1 変更 1 ブランチ 1 PR`（`gh pr create --base prime`）を遵守する（詳細は [`DEVELOPMENT.md`](./DEVELOPMENT.md) および [`../AGENTS.md`](../AGENTS.md) を参照）。
