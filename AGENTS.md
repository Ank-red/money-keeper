# AGENTS.md — MoneyKeeper

## 1. 共通規約の参照（作業開始前に必読）

本リポジトリでは、`ankred-handler-one`（並列パス `../ankred-handler-one/`）の共通規約を適用する。個別ルールと競合する場合は、本ファイルおよび本リポジトリ内の仕様書を優先する。

- 行動・運用ルール: `../ankred-handler-one/COMMON_AGENTS.md`（ローカル並列配置時のみ参照）
- 共通コーディング規約: `../ankred-handler-one/standards/common.md`（ローカル並列配置時のみ参照）
- 適用スタック規約: `../ankred-handler-one/standards/stack-svelte-ts.md`（ローカル並列配置時のみ参照）

単体リポジトリのみを開いており `../ankred-handler-one/` が存在しない場合は、本ファイルと [`README/DEVELOPMENT.md`](./README/DEVELOPMENT.md)・[`README/CODING_STANDARDS.md`](./README/CODING_STANDARDS.md)・[`README/CONTRIBUTING.md`](./README/CONTRIBUTING.md) に従って作業する。複数リポジトリにまたがる仕様変更や共通化が必要な場合は、独断で範囲を広げず開発者へ報告すること。

## 2. プロジェクト概要・開発運用

**MoneyKeeper** は、「お金を前に差し出す（forward）のを辞めよう」をコンセプトに、ユーザーの財務データをローカルで安全・自由に管理するための個人向け家計簿 PWA（Svelte 5 + TypeScript + Vite + Bun + BeerCSS v5）。

- エンドユーザー向け概要・使い方: [`README.md`](./README.md)（アプリ内蔵ガイドの正本）
- 開発手順・コマンド・リリース運用: [`README/DEVELOPMENT.md`](./README/DEVELOPMENT.md)
- コーディング規約・セキュリティ基準: [`README/CODING_STANDARDS.md`](./README/CODING_STANDARDS.md)
- 実装機能リスト・コントリビュート: [`README/CONTRIBUTING.md`](./README/CONTRIBUTING.md)

**開発・Git 運用要点**（詳細は `../ankred-handler-one/COMMON_AGENTS.md`（ローカル並列配置時のみ参照）に準拠）:

- **ブランチ・PR 運用**: `prime` への直接コミット／直接 push を禁止する。変更は `develop` ブランチへ統合（作業ブランチ `add/*`・`change/*`・`fix/*`・`remove/*`・`dev/*` はローカルで `develop` へ直接マージ可）し、全検証ゲート通過後に `origin/develop` へ push する。完成・実機確認後に `gh pr create --base prime --head develop` で Pull Request を発行する（最終承認・マージは開発者が実施）。Web / PWA アプリのため LTS ブランチ（`lts/v*`）は設けない。
- **Worktree 分離**: 同一リポジトリ内で並列実装する場合は `.worktrees/<branch>`（`.gitignore` 対象）で物理分離し、統合後に撤去する。
- **リリース・CI・本番配備（Release-Gated Deploy）**: バージョン更新（`bun run release`）・タグ作成・公開は開発者が実施する。CI・GitHub Release は単一の `.github/workflows/ci.yml` と `ank-dev ci-release` に集約し、本番 Web 環境への配備は安定版タグ（`vX.Y.Z`）発行時にのみ行う。
- **コミット規約**: 先頭は `Add:` / `Change:` / `Fix:` / `Remove:` / `Dev:` の 5 種のみ。前 4 種の 1 行目には関数名・ファイル名・技術専門用語を書かず、使う人から見た変化を平易な日本語で記述する。裏方変更・規約更新・CI・依存更新はすべて `Dev:` とする。
- **依存・ランタイム**: 公開済み共通基盤は SemVer 範囲指定（未公開のみ `#prime`）とし、`bun update` で更新する。フロントエンド系コマンドは `bun --bun` 経由で実行する。

## 3. リポジトリ固有の境界制約・セキュリティ不変条件

- **表側と裏方の完全分離**: `src/views/` および `src/components/` の `.svelte` は見た目と構造に専念させ、Svelte 5 Runes による状態管理は `src/states/*.svelte.ts`、Svelte 非依存の純粋ロジック・IndexedDB（Dexie）・パーサー・名寄せ統合エンジン・暗号化処理は `src/core/` に分離する。
- **`$state.snapshot()` 必須化**: `$state` Proxy オブジェクトや配列を `structuredClone()` や Dexie（IndexedDB）へ渡す直前は必ず `$state.snapshot()` でプレーン値へ変換し、`DataCloneError` を防止する。
- **ノイズ・消費誘導の排除**: 広告、レコメンド、ポイント誘導など、ユーザーの消費を促す UI を勝手に追加しないこと。
- **ローカルファースト＆ゼロ知識**: 財務データの正本は端末内の IndexedDB（Dexie v2）に置き、解析・集計・PIN ロック保護を端末内で完結させること。
- **2 層データモデルと非破壊統合**: 外部・手動から取り込んだ「生ログ（`RawEvent`）」と家計簿上の「取引（`Transaction`）」を分離し、銀行口座 → デビットカード → IC カードチャージのような振替チェーンや重複明細は生ログを壊さず統合エンジン（`src/core/reconciler.ts`）側でまとめ、手動分割・再統合も可能とすること。
- **疎結合なデータ取り込み**: 手動入力、CSV、明細メールパーサー、公開 API（OAuth）、IC カード（FeliCa / ICOCA）、Mobiry Days 等の取り込みはすべて共通の `RawEvent` を出力する `ImporterAdapter` / `DataConnector` 契約（`src/core/importer*.ts`・`src/core/connector*.ts`）として実装すること。
- **誤転送メール・HTML の安全処理**: メール取り込み時は HTML を一切 DOM 実行せずテキスト抽出のみ行い、OTP・セキュリティ警告・メルマガ等の非決済メールは取り込まず安全に破棄すること。
- **動的コード評価禁止・暗号・サニタイズ**: 数式ウィジェット評価に `eval` / `new Function` を絶対に使わない（`src/core/formulaParser.ts`）。カスタム CSS（`src/core/cssSanitizer.ts`）は改行 `@import`・16進/非16進エスケープ・`image-set`・外部 `url(...)` を徹底遮断し、カスタムページ Markdown（`src/core/markdown.ts`）は XSS・危険スキーム・外部画像ビーコン対策を施す。PIN ロック（`src/core/pinLock.ts`）は Web Crypto `PBKDF2-HMAC-SHA-256`（16B ソルト・210,000 回反復・定数時間比較・試行回数ロックアウト・復元時本人確認・反復回数範囲検証）を維持すること。
- **環境ファイル境界**: 個人設定や秘密情報を含む `.env` / `.env.*` / `.dev.vars*` は絶対に Git 追跡せず、任意の公開メタ変数例のみ `.env.example` へ記載する。

## 4. 検証ゲート

コード変更時は完了報告・PR 提出前に、以下がエラー・警告ゼロで通過することを確認する：

- 型・フォーマットチェック: `bun run check`（`bun --bun svelte-check` ＋ `bun check --no-script` ＋ `bun fmt`）
- ユニットテスト: `bun test`
- 本番ビルド検証: `bun run build`（`bun --bun vite build`）
- **UI 変更時の実測検収（必須）**: プレビューサーバー（例: `bun --bun vite preview --host 127.0.0.1 --port 4173`）を起動し、`chrome-devtools` MCP（`bunx` 構成・直列実行）で PC 幅（`1280×800`）・モバイル幅（`390×844`）のレイアウト崩れ無し・テーマ切替・主要操作・コンソールエラー 0 件を実測確認し、完了後にサーバープロセスを必ず停止すること。
