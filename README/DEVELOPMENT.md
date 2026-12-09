# MoneyKeeper — 開発ガイド

本ドキュメントでは、MoneyKeeper の開発環境前提、コマンド一覧、2 層データモデルおよび `ankred-e2ee-summary-v1` 共通契約、検証ゲート、PR・自動プレリリース運用をまとめます。

エンドユーザー向けの機能紹介・使い方ガイドは [`README.md`](../README.md)、コーディング細則とセキュリティ規約は [`CODING_STANDARDS.md`](./CODING_STANDARDS.md) を参照してください。

---

## 1. 開発環境前提・技術スタック

- **ランタイム / パッケージ管理**: **Bun**（Node.js 非依存。CI / ローカル共通で `bun --bun` 経由で Vite / Svelte Check を実行し、Node.js 同居環境でのランタイム逸脱を防止）
- **フロントエンド**: Svelte 5 (Runes) / TypeScript (`strict: true`) / Vite / SCSS / BeerCSS v5 / `vite-plugin-pwa`
- **ローカル永続化**: IndexedDB (`Dexie.js` v2)
- **配信・ホスティング（出荷配備 / Release-Gated Deploy 原則）**:
  - **Cloudflare Pages**（`.github/workflows/deploy.yml`・`wrangler.toml` の `pages_build_output_dir = "./dist"` により `dist/` を公開）。`prime` マージでは本番自動更新せず、安定版タグ（`vX.Y.Z`）push 時に本番配備し、`workflow_dispatch` から Preview / Production 配備を実行可能。
  - **GitHub Pages**（`.github/workflows/deploy_github.yml` にて `GITHUB_PAGES=true` で `/money-keeper/` サブパス向けビルド）。安定版タグ（`vX.Y.Z`）または手動 `workflow_dispatch` のみ配備。
- **ビルド構成**: プロジェクトルート直下 `index.html` ＋ `public/`（PWA アイコン・`404.html`）標準構成。
- **公開メタデータ環境変数（任意）**:
  - 既定では `package.json` および `vite.config.ts` の ANKRED 既定値が使用されます。
  - セルフホスト等で公開タイトル・URL・提供者情報を上書きする場合のみ、[`.env.example`](../.env.example) を `.env` または `.env.local` へコピーして利用してください（`.env` / `.env.*` / `.dev.vars*` は `.gitignore` で除外済みです。秘密情報を `VITE_*` 変数へ記載しないでください）。

---

## 2. 開発・検証コマンド一覧（`bun --bun` 前提）

```bash
# 依存パッケージのインストール
bun install

# 開発サーバー起動（ポート 3123・内部で bun --bun vite を実行）
bun run dev

# ローカル検証ゲート（型チェック + Bun Lint + bun fmt 自動整形）
bun run check

# CI 同等検証ゲート（ファイルを書き換えずに型・構文・フォーマットを検証）
bun run check:ci

# ユニットテスト実行
bun test

# 本番ビルド（出力先: dist/・内部で bun --bun vite build を実行）
bun run build

# GitHub Pages サブパス（/money-keeper/）向けビルド
GITHUB_PAGES=true bun run build

# ビルド成果物のローカルプレビュー（ポート 3123）
bun run preview

# AI コンテキスト生成・変更履歴生成・内部依存追従（@ankred/toolkit-dev#prime）
bun run context
bun run changelog
bun update
```

※ Vite や `svelte-check` を手動で直接起動する場合も、`bun --bun vite preview --host 127.0.0.1 --port 4173` や `bun --bun svelte-check --tsconfig ./tsconfig.json` のように `bun --bun` を付与して Bun ランタイムを固定してください。

---

## 3. アーキテクチャ：2 層データモデルと `ankred-e2ee-summary-v1` 共通契約

### 3-1. レイヤー分離

- `src/core/`: Svelte 非依存の純粋 TypeScript（型定義、Dexie スキーマ、残高計算、非破壊名寄せ、バックアップ、数式パーサー、PIN ロック、安全 Markdown、CSS サニタイザ、インポーター、E2EE サマリー契約）
- `src/states/*.svelte.ts`: Svelte 5 Runes によるリアクティブ状態管理と永続化調停（IndexedDB / `structuredClone` 境界では必ず `$state.snapshot()` を適用）
- `src/components/`・`src/views/`: 表示とユーザー操作に専念する UI コンポーネント

### 3-2. 2 層家計台帳モデル（非破壊統合）

1. **1 層目: `RawEvent`（生ログ）**
   - 手動入力・CSV・利用明細メール・将来アダプター（ICOCA / FeliCa・Mobiry Days・OAuth API）すべてが共通の `ImporterAdapter` 契約を通じて出力する一次データ。
   - `externalId` による重複排除キーと元ペイロード（`payload`）を非破壊で保持する。
2. **2 層目: `Transaction`（統合済み取引）**
   - 残高計算・月次集計・カテゴリ別支出・予算消化率・数式変数の正本。
   - `rawEventIds` で 1 層目へ紐づき、`src/core/reconciler.ts` が重複明細（速報メール＋確定 CSV）や多段振替チェーン（例: 銀行口座 → デビットカード → IC カードチャージ）を自動統合する。
   - ユーザーは `splitTransaction` / `mergeTransactions` によりいつでも手動分割・再統合でき、分割済み取引は `skipAutoReconcile` で意図しない再統合を防止する。

### 3-3. `ankred-e2ee-summary-v1` 共通契約（`ank.red` 共通パスキー連携）

MoneyKeeper（送信側）と UNIRK（受信側）の間で、プライバシーとゼロ知識原則を維持したまま財務サマリーを受け渡すための共通暗号化エンベロープ契約です。

- **スキーマ識別子**: `ankred-e2ee-summary-v1`（スキーマバージョン明示により将来の後方互換・検証を担保）
- **鍵導出**: `ank.red` 共通パスキー（WebAuthn PRF 拡張）から端末内で対称鍵を導出し、鍵素材および平文を外部へ送信しない。
- **暗号化方式**: Web Crypto API の **AES-256-GCM**（出力ごとにランダム 96-bit IV を生成し、改ざん検知タグ付きでエンベロープ化）。
- **最小権限ペイロード原則**: 暗号化対象は対象年月・月次収支（収入／支出／収支差額）・総資産残高・予算消化状況・生成タイムスタンプ等の集計サマリーに限定し、個別の加盟店名や `RawEvent` 生ログは含めない。
- **ゼロ知識ブリッジ原則**: 同期・中継手段を併用する場合も暗号文エンベロープのみを取り扱い、サーバー側へ復号鍵や仕訳・集計ロジックを持ち込まない。

---

## 4. テスト・`chrome-devtools` MCP UI 検証ゲート

変更のコミット前および PR 提出前には、以下すべてのゲートがエラー・警告ゼロで通過することを確認します。

1. **静的チェック・フォーマット確認**:
   ```bash
   bun run check:ci
   ```
2. **ユニットテスト**:
   ```bash
   bun test
   ```
3. **本番ビルド**:
   ```bash
   bun run build
   ```
4. **UI 変更時の `chrome-devtools` MCP 実測検収（必須）**:
   - `bun --bun vite preview --host 127.0.0.1 --port 4173` 等でローカルプレビューサーバーを起動し、`chrome-devtools` MCP（`bunx` 構成・直列実行）で実ブラウザ検証を実施します。
   - **必須確認項目**:
     - PC 幅（`1280×800`）およびモバイル幅（`390×844`）で横溢れ（`overflowX`）やレイアウト崩れがないこと
     - `list_console_messages` で JavaScript 例外・404・CSP 違反が **0 件** であること
     - ライト／ダークテーマ切替、PIN ロック解除、取引追加・編集、CSV / メール取込、設定画面・カスタムページの主要インタラクションが正常に動作すること
   - 検証完了後は起動したプレビューサーバーを必ず停止します。

---

## 5. PR 運用・Worktree 開発・自動プレリリース手順

### 5-1. ブランチ戦略と Worktree 分離

- **1 変更 1 ブランチ 1 PR**: `prime` ブランチへの直接コミット・直接 push は禁止です。目的別の作業ブランチ（`feat/*`, `fix/*`, `sec/*`, `docs/*`）を切り、`gh pr create --base prime` で Pull Request を提出します。
- **Worktree 並列開発**: 同一リポジトリ内で複数タスクを並列進行する場合は、共通型・境界契約を先行確定した上で `.worktrees/<branch>`（`.gitignore` 対象）へ Worktree を分離し、PR 統合後に不要な Worktree を削除します。
- **PR CI**: Pull Request 作成・更新時は `.github/workflows/ci.yml`（最小権限 `contents: read`・`persist-credentials: false`）が `check:ci`・`bun test`・`bun run build` を自動実行します。

### 5-2. 自動プレリリース手順（PR 同梱バンプ）

1. 作業ブランチ上でプレリリース版を更新し、バージョン変更コミットを PR に同梱します：
   ```bash
   bun run release:pre -- --no-push
   ```
2. PR のレビュー・CI 通過後に `prime` へマージされると、`.github/workflows/release.yml` が自動起動します。
3. `verify` ジョブ（`permissions: contents: read`・`persist-credentials: false`）が `package.json` の `*-pre.*` バージョンと未作成タグ `v<version>` を検知し、`check:ci`・`bun test`・`bun run build` を再検証します。
4. 検証通過後、`release` ジョブが注釈付きタグ `v<version>` を自動作成・push し、`ank-release-notes` で生成したリリースノート付きで GitHub Pre-release を公開します。

### 5-3. 安定版リリース・手動実行

- 安定版（`vX.Y.Z`）は `prime` push では自動公開されません。承認後に `vX.Y.Z` タグを push することで `.github/workflows/release.yml` が正式リリースを公開します。
- GitHub Actions の `workflow_dispatch` からは、対象タグ（省略時は最新タグ）と `prerelease` 判定モード（`auto` / `true` / `false`、既定 `auto`）を指定してリリースノート再生成・更新を行えます。

---

## 6. 関連ドキュメント

- [エンドユーザー向け README](../README.md)
- [コーディング規約](./CODING_STANDARDS.md)
- [実装機能リスト・コントリビュート](./CONTRIBUTING.md)
- [更新履歴](./CHANGELOG.md)
- [エージェント運用規約](../AGENTS.md)
