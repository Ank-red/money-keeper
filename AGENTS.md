# AGENTS.md — MoneyKeeper

## 1. 共通規約の参照（作業開始前に必読）

本リポジトリでは、ワークスペース先頭の共通フォルダ `ankred-handler-one`（並列パス `../ankred-handler-one/`）の以下ルールを適用する。
※個別ルールと競合する場合は、本ファイルおよび本リポジトリ内の仕様書を優先する。

- 行動・運用ルール: [`../ankred-handler-one/COMMON_AGENTS.md`](../ankred-handler-one/COMMON_AGENTS.md)
- 共通コーディング規約: [`../ankred-handler-one/standards/common.md`](../ankred-handler-one/standards/common.md)
- 適用スタック規約:
  - [`../ankred-handler-one/standards/stack-svelte-ts.md`](../ankred-handler-one/standards/stack-svelte-ts.md)

※単体リポジトリのみを開いており `../ankred-handler-one/` が存在しない場合は、本ファイルと [`README.md`](./README.md) / [`README/CONTRIBUTING.md`](./README/CONTRIBUTING.md) / [`README/CODING_STANDARDS.md`](./README/CODING_STANDARDS.md) に従って作業すること。

## 2. プロジェクト概要・固有ドキュメント

**MoneyKeeper** は、「お金を前に差し出す（forward）のを辞めよう」をコンセプトに、ユーザーの財務データをローカルで安全・自由に管理するための個人向け家計簿 PWA（Svelte 5 + TypeScript + Vite + Bun + BeerCSS v5）。

- コンセプト・概要: [`README.md`](./README.md)
- 機能リスト・開発規約: [`README/CONTRIBUTING.md`](./README/CONTRIBUTING.md)
- コーディング規約・セキュリティ基準: [`README/CODING_STANDARDS.md`](./README/CODING_STANDARDS.md)

## 3. リポジトリ固有の境界制約

- **表側と裏方の完全分離**: `src/views/` および `src/components/` の `.svelte` は見た目と構造に専念させ、Svelte 5 Runes による状態管理は `src/states/*.svelte.ts`、Svelte 非依存の純粋ロジック・IndexedDB（Dexie）・パーサー・名寄せ統合エンジン・暗号化処理は `src/core/` に分離する。
- **ノイズ・消費誘導の排除**: 広告、レコメンド、ポイント誘導など、ユーザーの消費を促す UI を勝手に追加しないこと。
- **ローカルファースト＆ゼロ知識**: 財務データの正本は端末内の IndexedDB（Dexie v2）に置く。Cloudflare 側（Workers / D1 / R2 / Email Routing）は「E2EE 暗号化データの同期倉庫」および「転送メールを中身を見ずに公開鍵暗号化して一時キューへ積む受け口」としての**純粋なブリッジ機能のみ**に徹し、仕訳・パース・集計ロジックをサーバー側へ一切組み込まないこと。
- **2層データモデルと非破壊統合**: 外部・手動から取り込んだ「生ログ（`RawEvent`）」と家計簿上の「取引（`Transaction`）」を分離し、銀行口座 → デビットカード → ICカードチャージのような振替チェーンや重複明細は生ログを壊さず統合エンジン（`src/core/reconciler.ts`）側でまとめ、手動分割・再統合も可能とすること。
- **疎結合なデータ取り込み**: 手動入力、CSV、明細メールパーサー、公開 API（OAuth）、IC カード（FeliCa / ICOCA）、Mobiry Days 等の取り込みはすべて共通の `RawEvent` を出力する `ImporterAdapter` 契約（`src/core/importers/`）として実装すること。
- **誤転送メール・HTML の安全処理**: メール取り込み時は HTML を一切 DOM 実行せずテキスト抽出のみ行い、OTP・セキュリティ警告・メルマガ等の非決済メールは取り込まず安全に破棄すること。
- **動的コード評価禁止・暗号・サニタイズ**: 数式ウィジェット評価に `eval` / `new Function` を絶対に使わない（`src/core/formulaParser.ts`）。カスタム CSS（`src/core/cssSanitizer.ts`）とカスタムページ Markdown（`src/core/markdown.ts`）は XSS / CSS インジェクション対策を施し、PIN ロック（`src/core/pinLock.ts`）は Web Crypto `PBKDF2-HMAC-SHA-256`（16B ソルト・210,000 回反復・定数時間比較）で実装すること。

## 4. 検証ゲート（完了報告前に必須実行）

コードを変更したら、完了報告前に以下がエラー・警告ゼロで通過することを確認する：

- 型・フォーマットチェック: `bun run check`（CI 同等検証: `bun run check:ci`）
- ユニットテスト: `bun test`
- ビルド検証: `bun run build`
