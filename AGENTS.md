# AGENTS.md — MoneyKeeper

## 1. 共通規約の参照（作業開始前に必読）

本リポジトリでは、ワークスペース先頭の共通フォルダ `ankred-handler-one`（並列パス `../ankred-handler-one/`）の以下ルールを適用する。
※個別ルールと競合する場合は、本ファイルおよび本リポジトリ内の仕様書を優先する。

- 行動・運用ルール: [`../ankred-handler-one/COMMON_AGENTS.md`](../ankred-handler-one/COMMON_AGENTS.md)
- 共通コーディング規約: [`../ankred-handler-one/standards/common.md`](../ankred-handler-one/standards/common.md)
- 適用スタック規約:
  - [`../ankred-handler-one/standards/stack-svelte-ts.md`](../ankred-handler-one/standards/stack-svelte-ts.md)

※単体リポジトリのみを開いており `../ankred-handler-one/` が存在しない場合は、本ファイルと [`README.md`](./README.md) / [`README/CONTRIBUTING.md`](./README/CONTRIBUTING.md) に従って作業すること。

## 2. プロジェクト概要・固有ドキュメント

**MoneyKeeper** は、「お金を前に差し出す（forward）のを辞めよう」をコンセプトに、ユーザーの財務データをローカルで安全・自由に管理するための個人向け家計簿 PWA（Svelte 5 + TypeScript + Vite + Bun）。

- コンセプト・概要: [`README.md`](./README.md)
- 機能リスト・開発規約: [`README/CONTRIBUTING.md`](./README/CONTRIBUTING.md)

## 3. リポジトリ固有の境界制約

- **表側と裏方の完全分離**: `.svelte` は見た目と構造に専念させ、Svelte 5 Runes による状態管理は `src/states/*.svelte.ts`、Svelte 非依存の純粋ロジック・IndexedDB（Dexie）・パーサー・統合エンジン・暗号化処理は `src/core/` に分離する。
- **ノイズ・消費誘導の排除**: 広告、レコメンド、ポイント誘導など、ユーザーの消費を促す UI を勝手に追加しないこと。
- **ローカルファースト＆ゼロ知識**: 財務データの正本は端末内の IndexedDB に置く。Cloudflare 側（Workers / D1 / R2 / Email Routing）は「E2EE 暗号化データの同期倉庫」および「転送メールを中身を見ずに公開鍵暗号化して一時キューへ積む受け口」としての**純粋なブリッジ機能のみ**に徹し、仕訳・パース・集計ロジックをサーバー側へ一切組み込まないこと。
- **2層データモデルと非破壊統合**: 外部・手動から取り込んだ「生ログ（`RawEvent`）」と家計簿上の「取引（`Transaction`）」を分離し、銀行口座 → デビットカード → ICカードチャージのような振替チェーンは生ログを壊さず統合エンジン側でまとめること。
- **疎結合なデータ取り込み**: 手動入力、CSV、明細メールパーサー、公開 API（OAuth）、IC カード（FeliCa）、Mobiry Days 等の取り込みはすべて共通の `RawEvent` を出力する独立アダプターとして実装すること。
- **誤転送メールの安全処理**: 転送メールには明細以外の通知（OTP、セキュリティ警告、メルマガ等）が混入する前提とし、端末側での復号・パース時に明細と判定できないものは取り込まず安全に破棄すること。

## 4. 検証ゲート（完了報告前に必須実行）

コードを変更したら、完了報告前に以下がエラー・警告ゼロで通過することを確認する：

- 型・フォーマットチェック: `bun run check`（CI 同等検証: `bun run check:ci`）
- ビルド検証: `bun run build`
