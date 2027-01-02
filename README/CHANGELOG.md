# 更新履歴

## [1.1.0] - 2027-01-02

### 🛠️ 変更・改善

- 画面骨格とナビゲーションを共通デザイン基盤へ刷新し優先度付き自動畳み込みに対応 ([`a0abbea`](https://github.com/Ank-red/money-keeper/commit/a0abbea))

## [1.0.1] - 2027-01-02

### 🐛 修正

- 取り込み画面の二重表示と通信中継の送信元検証を修正し上部バーを統合 ([`3b90764`](https://github.com/Ank-red/money-keeper/commit/3b90764))

## [1.0.0] - 2026-12-26

### 🛠️ 変更・改善

- オフライン環境でも日本語フォントが崩れず表示されるようアプリ内に書体を同梱 ([`8f2abfc`](https://github.com/Ank-red/money-keeper/commit/8f2abfc))
- CI/リリース/配備を単一 ci.yml へ統合し release スクリプトを 1 行化 ([`e4dec48`](https://github.com/Ank-red/money-keeper/commit/e4dec48))

### 🗑️ 削除

- パスキーを使った外部アプリ向け家計サマリー連携機能を廃止 ([`ddb8b9b`](https://github.com/Ank-red/money-keeper/commit/ddb8b9b))

## [1.0.0-pre.5] - 2026-12-11

### ✨ 追加

- 口座カテゴリ管理・階層カテゴリ即時追加・口座別数式チップUIを実装しモバイル崩れを修正 ([`69fe200`](https://github.com/Ank-red/money-keeper/commit/69fe200))

### 🛠️ 変更・改善

- 口座カテゴリ・連動ルール・階層カテゴリ・口座別数式のドキュメントを更新 ([`c4712b9`](https://github.com/Ank-red/money-keeper/commit/c4712b9))
- 口座カテゴリ・連動ルール・親子カテゴリ・口座別数式へコアモデルを刷新 ([`b4af407`](https://github.com/Ank-red/money-keeper/commit/b4af407))

## [1.0.0-pre.4] - 2026-12-11

### 🛠️ 変更・改善

- メニューを下タブバーと左右ドロワーの3系統へ統一し設定締め出し防止を追加 ([`4b4f811`](https://github.com/Ank-red/money-keeper/commit/4b4f811))
- ダッシュボードを廃止しMarkdownウィジェット式のカスタムページへ一本化 ([`1338fe2`](https://github.com/Ank-red/money-keeper/commit/1338fe2))

### 🐛 修正

- 取り込み済みCSV明細の再選択を防止しプレビュー表示を軽量化 ([`3f595f7`](https://github.com/Ank-red/money-keeper/commit/3f595f7))
- CSV取り込み時の口座残高ズレと大量明細読み込み時の遅延を修正 ([`c241386`](https://github.com/Ank-red/money-keeper/commit/c241386))

## [1.0.0-pre.3] - 2026-12-11

### 🐛 修正

- オクトパスエナジー連携の通信エラーを解消し画面説明と入力欄を改善 ([`e3c52bb`](https://github.com/Ank-red/money-keeper/commit/e3c52bb))
- モバイル画面での割り当て一覧の重なりと統合明細の表示崩れを修正 ([`507a45a`](https://github.com/Ank-red/money-keeper/commit/507a45a))

## [1.0.0-pre.2] - 2026-12-11

### ✨ 追加

- 振替・デビット引き落とし連鎖とAmazon割引の自動統合に対応 ([`632ec8d`](https://github.com/Ank-red/money-keeper/commit/632ec8d))
- CSV取り込み時の口座・カテゴリ割り当て記憶と口座なし管理に対応 ([`c02247f`](https://github.com/Ank-red/money-keeper/commit/c02247f))

### 🛠️ 変更・改善

- 大量明細時のタイムライン描画を高速化し割り当て確認画面を追加 ([`e61f030`](https://github.com/Ank-red/money-keeper/commit/e61f030))

## [1.0.0-pre.1] - 2026-12-10

### ✨ 追加

- 交通系ICカード読み取りとレシート・画面画像の文字認識取り込み機能を追加 ([`f1c784f`](https://github.com/Ank-red/money-keeper/commit/f1c784f))
- オクトパスエナジーの電力使用量確認と電気代取り込み機能を追加 ([`057e54f`](https://github.com/Ank-red/money-keeper/commit/057e54f))
- 家計簿明細ファイルの読み込みとフォルダ同期および取引データの初期化機能を追加 ([`46fecc9`](https://github.com/Ank-red/money-keeper/commit/46fecc9))

### 🛠️ 変更・改善

- タイムラインの絞り込みと素早いカテゴリ・メモ編集およびカテゴリ整理を改善 ([`986fcb2`](https://github.com/Ank-red/money-keeper/commit/986fcb2))
- 全画面表示と画面切り替えアニメーションおよびアプリ導入表示を改善 ([`f08a96c`](https://github.com/Ank-red/money-keeper/commit/f08a96c))

## [0.1.5-pre.5] - 2026-12-10

### 🐛 修正

- 各画面のカード内側余白が消えていた表示崩れと上部ナビゲーションの表示を修正 ([`0faba22`](https://github.com/Ank-red/money-keeper/commit/0faba22))

## [0.1.5-pre.4] - 2026-12-10

### 🐛 修正

- アプリアイコン等の配信漏れを解消し安定版タグ連動の配備へ整備 ([`8f55b7f`](https://github.com/Ank-red/money-keeper/commit/8f55b7f))

### 📝 その他

- 開発者URLを変更 ([`66f8981`](https://github.com/Ank-red/money-keeper/commit/66f8981))

## [0.1.5-pre.3] - 2026-12-08

### ✨ 追加

- ANKRED Passkey と E2EE 財務サマリーブリッジ送信機能を実装 ([`b4e6d86`](https://github.com/Ank-red/money-keeper/commit/b4e6d86))

### 🐛 修正

- index.html にローカル favicon 宣言を追加して 404 コンソールエラーを解消 ([`5f2c460`](https://github.com/Ank-red/money-keeper/commit/5f2c460))
- BeerCSS v5 セレクト統一・モバイル下部ナビ調整・A11y・PIN 遅延ロードと内蔵ガイドを実装 ([`3cfe155`](https://github.com/Ank-red/money-keeper/commit/3cfe155))
- 名寄せ・振替チェーン統合・CSV カテゴリ照合および状態層の Proxy 保護と編集維持不具合を修正 ([`f318424`](https://github.com/Ank-red/money-keeper/commit/f318424))
- CSS サニタイザ・PIN ロックアウト・バックアップ検証・Markdown・数式・メール解析を強化 ([`2b516bc`](https://github.com/Ank-red/money-keeper/commit/2b516bc))

### 🗑️ 削除

- 未使用の互換シム src/core/balanceEngine.ts を削除 ([`c20a4a2`](https://github.com/Ank-red/money-keeper/commit/c20a4a2))

## [0.1.5-pre.2] - 2026-12-07

### ✨ 追加

- ウィジェット永続化・カスタムページ・メニュー設定・PIN ロック画面・設定拡張を実装 ([`6f77600`](https://github.com/Ank-red/money-keeper/commit/6f77600))
- AccountsView・TimelineView・ImportView・取引編集削除対応を実装 ([`ddf993b`](https://github.com/Ank-red/money-keeper/commit/ddf993b))
- 安全数式パーサー・XSS 安全 Markdown・CSV/非実行メールインポーターを実装 ([`e0a05a0`](https://github.com/Ank-red/money-keeper/commit/e0a05a0))
- Dexie v2 マイグレーション・名寄せエンジン・バックアップ・PIN ロック・状態層を整備 ([`8de9ea4`](https://github.com/Ank-red/money-keeper/commit/8de9ea4))

### 🛠️ 変更・改善

- 画面コンポーネントを src/pages から src/views へ再編 ([`efb0618`](https://github.com/Ank-red/money-keeper/commit/efb0618))

### 🐛 修正

- PIN ロック有効時の起動直後チラつきを軽量キャッシュと描画ガードで防止 ([`f1ce2a1`](https://github.com/Ank-red/money-keeper/commit/f1ce2a1))

## [0.1.5-pre.1] - 2026-12-07

### ✨ 追加

- コアデータモデル・Dexie 永続化基盤・残高集計エンジンを追加 ([`e56b0bd`](https://github.com/Ank-red/money-keeper/commit/e56b0bd))

### 🛠️ 変更・改善

- 全画面・ダイアログ・スタイルを BeerCSS v5 仕様へ適合 ([`a3a3439`](https://github.com/Ank-red/money-keeper/commit/a3a3439))
- 全依存パッケージを最新化し svelte-routing を自前軽量ルータへ置換 ([`783068f`](https://github.com/Ank-red/money-keeper/commit/783068f))
- Svelte 5 Runes 状態層へ移行し重大 UI バグと取引登録フローを修復 ([`e239427`](https://github.com/Ank-red/money-keeper/commit/e239427))

### 🐛 修正

- index.html の重複属性・zoom 制限および旧名義・ID 重複を修正 ([`f00e14f`](https://github.com/Ank-red/money-keeper/commit/f00e14f))
- vite.config.ts と uuid 参照を修復し @ankred/toolkit-dev v1.0.0-pre.3 および Bun デプロイへ統一 ([`c9240fb`](https://github.com/Ank-red/money-keeper/commit/c9240fb))

### 📝 その他

- 実装すべき機能を更新 ([`1637468`](https://github.com/Ank-red/money-keeper/commit/1637468))
- 活動名義変更に伴うAboutの変更 ([`5dd568b`](https://github.com/Ank-red/money-keeper/commit/5dd568b))
- スペルをミスってるファイルがなぜか放置されていたのを削除 ([`c39f18c`](https://github.com/Ank-red/money-keeper/commit/c39f18c))
- README関連ファイルのファイル名ミスを修正 ([`36924f7`](https://github.com/Ank-red/money-keeper/commit/36924f7))

## [0.1.4] - 2025-06-11

### 🐛 修正

- beercssの更新とそれに伴う改修 ([`1ffc5fa`](https://github.com/Ank-red/money-keeper/commit/1ffc5fa))

### 📝 その他

- AIによるコードの整理 ([`ac60fe6`](https://github.com/Ank-red/money-keeper/commit/ac60fe6))
- NPMパッケージアップデート ([`f246314`](https://github.com/Ank-red/money-keeper/commit/f246314))

## [0.1.3] - 2025-05-27

### ✨ 追加

- アプリについてのページに開発者と協力してくれたAIを掲載。およびカードデザインを変更 ([`7b266eb`](https://github.com/Ank-red/money-keeper/commit/7b266eb))

### 🐛 修正

- スマホ表示の際に表示内容がタブバーの後ろに隠れることがある不具合の修正 ([`0d86216`](https://github.com/Ank-red/money-keeper/commit/0d86216))
- 新機能のデザインや挙動周りを調整 ([`6e4600c`](https://github.com/Ank-red/money-keeper/commit/6e4600c))

### 📝 その他

- NPMパッケージアップデート ([`2e8f28c`](https://github.com/Ank-red/money-keeper/commit/2e8f28c))
- README更新 ([`a667409`](https://github.com/Ank-red/money-keeper/commit/a667409))

## [0.1.2] - 2025-05-26

### ✨ 追加

- 家計簿履歴機能の実装 ([`f2bec33`](https://github.com/Ank-red/money-keeper/commit/f2bec33))
- ダッシュボードにドラッグアンドドロップできるウィジェットを配置できる機能を実装 ([`08e6e32`](https://github.com/Ank-red/money-keeper/commit/08e6e32))

### 📝 その他

- NPMパッケージアップデート ([`cc6a7b6`](https://github.com/Ank-red/money-keeper/commit/cc6a7b6))
- ディレクトリの整理 ([`3a32fa6`](https://github.com/Ank-red/money-keeper/commit/3a32fa6))
- NPMパッケージアップデート ([`15697ce`](https://github.com/Ank-red/money-keeper/commit/15697ce))
- Revert "test" ([`fe3bd80`](https://github.com/Ank-red/money-keeper/commit/fe3bd80))
- test ([`caa186e`](https://github.com/Ank-red/money-keeper/commit/caa186e))

## [0.1.1] - 2025-05-25

### ✨ 追加

- ユーザーカラー設定にプリセットボタンを設置 ([`65de262`](https://github.com/Ank-red/money-keeper/commit/65de262))

### 🐛 修正

- metaタグのtheme-colorを修正 ([`93704c1`](https://github.com/Ank-red/money-keeper/commit/93704c1))

### 📝 その他

- README.mdから「実装すべき機能」と「更新履歴の書き方」セクションをREADME/CONTRIBUTING.mdに移動 ([`b8d54d2`](https://github.com/Ank-red/money-keeper/commit/b8d54d2))

## [0.1.0] - 2025-05-07

### ✨ 追加

- 色選択用のカラーピッカーを導入 ([`8c24ad2`](https://github.com/Ank-red/money-keeper/commit/8c24ad2))

### 🛠️ 変更・改善

- ボタンのクリック時のアニメーションをrippleに変更 ([`ab6ef5a`](https://github.com/Ank-red/money-keeper/commit/ab6ef5a))

### 🐛 修正

- アプリバーのダッシュボードボタンのリンク先が誤っていたのを修正 ([`eebbe06`](https://github.com/Ank-red/money-keeper/commit/eebbe06))

### 🗑️ 削除

- 設定から不要になったコードを削除 ([`448fb9e`](https://github.com/Ank-red/money-keeper/commit/448fb9e))

### 📝 その他

- README更新 ([`e2b9217`](https://github.com/Ank-red/money-keeper/commit/e2b9217))
- テーマモード切り替えボタンのコードを新しい記法に更新など ([`1cc9ac6`](https://github.com/Ank-red/money-keeper/commit/1cc9ac6))
- テーマモード切り替えボタンのコードを新しい記法に更新 ([`00a6030`](https://github.com/Ank-red/money-keeper/commit/00a6030))

## [0.0.10] - 2025-05-07

### 🐛 修正

- PWAが正常に動作しない不具合を修正 ([`1ce90ad`](https://github.com/Ank-red/money-keeper/commit/1ce90ad))

## [0.0.9] - 2025-05-07

### ✨ 追加

- OGP対応 ([`a6bf9c8`](https://github.com/Ank-red/money-keeper/commit/a6bf9c8))
- PWA対応 ([`76354ad`](https://github.com/Ank-red/money-keeper/commit/76354ad))

### 🛠️ 変更・改善

- ユーザーカラーに画像を設定する機能は廃止 ([`89f58fc`](https://github.com/Ank-red/money-keeper/commit/89f58fc))

### 🐛 修正

- イントロダクションがモバイルだと表示が崩れるのを修正 ([`b096af1`](https://github.com/Ank-red/money-keeper/commit/b096af1))

## [0.0.8] - 2025-05-07

### ✨ 追加

- 各種フォントを指定、同梱 ([`0568813`](https://github.com/Ank-red/money-keeper/commit/0568813))
- イントロダクションページを追加 ([`d4fa147`](https://github.com/Ank-red/money-keeper/commit/d4fa147))

### 🛠️ 変更・改善

- Introductionで使用する画像をWEBPに置き換え ([`3f3196c`](https://github.com/Ank-red/money-keeper/commit/3f3196c))
- ダッシュボードのパスはdashboardに変更。および相対パスの不具合を修正 ([`b8f8aee`](https://github.com/Ank-red/money-keeper/commit/b8f8aee))

## [0.0.7] - 2025-05-07

### ✨ 追加

- 現在表示されているページに合わせてタブバーのボタンとナビゲーションドロワーのボタンを強調 ([`4d42d82`](https://github.com/Ank-red/money-keeper/commit/4d42d82))

### 🛠️ 変更・改善

- デザイン微調整、未実装ボタンの削除、コード整理など ([`3a8d0a8`](https://github.com/Ank-red/money-keeper/commit/3a8d0a8))
- Linkタグをaタグでの指定に変更 ([`3da9aef`](https://github.com/Ank-red/money-keeper/commit/3da9aef))

### 📝 その他

- viteconfig修正 ([`06d0abb`](https://github.com/Ank-red/money-keeper/commit/06d0abb))
- GithubActions整理 ([`f23ed9e`](https://github.com/Ank-red/money-keeper/commit/f23ed9e))
- GithubActions修正 ([`8a9c88f`](https://github.com/Ank-red/money-keeper/commit/8a9c88f))

## [0.0.6] - 2025-05-07

### ✨ 追加

- NotFoundページを追加 ([`6e60fca`](https://github.com/Ank-red/money-keeper/commit/6e60fca))

### 🐛 修正

- ベースパス変更時にルーティングが正常に動作しない不具合を修正 ([`eeed378`](https://github.com/Ank-red/money-keeper/commit/eeed378))

### 📝 その他

- NPMパッケージアップデート ([`f4dc619`](https://github.com/Ank-red/money-keeper/commit/f4dc619))
- シングルファイルでのビルドを廃止 ([`07f112b`](https://github.com/Ank-red/money-keeper/commit/07f112b))
- ローカルサーバーのポート番号を変更 ([`4384405`](https://github.com/Ank-red/money-keeper/commit/4384405))
- GithubActionsの設定ファイル名変更 ([`16db651`](https://github.com/Ank-red/money-keeper/commit/16db651))
- GithubActionsの設定がミスっていたので修正 ([`d69025e`](https://github.com/Ank-red/money-keeper/commit/d69025e))
- GitHub Pagesでも正常に表示できるようにビルド設定を更新できてなかったので修正 ([`d5452e5`](https://github.com/Ank-red/money-keeper/commit/d5452e5))
- GitHub Pagesでも正常に表示できるようにビルド設定を更新 ([`59c1054`](https://github.com/Ank-red/money-keeper/commit/59c1054))
- editorconfigを追加 ([`9c593c4`](https://github.com/Ank-red/money-keeper/commit/9c593c4))
- VSCode向けにワークスペースの推奨拡張機能を追加 ([`a152d45`](https://github.com/Ank-red/money-keeper/commit/a152d45))
- Changelog再生成 ([`53db95a`](https://github.com/Ank-red/money-keeper/commit/53db95a))
- npmスクリプトの整理 ([`8e56265`](https://github.com/Ank-red/money-keeper/commit/8e56265))
- README更新 ([`919be5f`](https://github.com/Ank-red/money-keeper/commit/919be5f))
- ブランチ名更新に合わせてGitHub Actionsの記述を更新 ([`291e06b`](https://github.com/Ank-red/money-keeper/commit/291e06b))
- gitignore修正 ([`3a77f4b`](https://github.com/Ank-red/money-keeper/commit/3a77f4b))
- VSCode向けにワークスペースの推奨拡張機能を追加 ([`759ee48`](https://github.com/Ank-red/money-keeper/commit/759ee48))
- README更新 ([`b7be392`](https://github.com/Ank-red/money-keeper/commit/b7be392))

## [0.0.5] - 2025-04-20

### 🛠️ 変更・改善

- iconフォルダをassetsフォルダに変更 ([`a934429`](https://github.com/Ank-red/money-keeper/commit/a934429))

### 🐛 修正

- ビルド時にアセットが正常に読み込まれない不具合を修正 ([`e79b065`](https://github.com/Ank-red/money-keeper/commit/e79b065))
- ローカルストレージに保存されたテーマが正しく適用されない不具合を修正 ([`f93ecd7`](https://github.com/Ank-red/money-keeper/commit/f93ecd7))
- ダッシュボードの表記が「ダッシュボート」になっていたのを修正 ([`5592a6e`](https://github.com/Ank-red/money-keeper/commit/5592a6e))

### 📝 その他

- Github Actionsのフォルダパスミスを修正 ([`7130955`](https://github.com/Ank-red/money-keeper/commit/7130955))
- GitHub Pagesにデプロイ結果を出力 ([`bf2bb3f`](https://github.com/Ank-red/money-keeper/commit/bf2bb3f))
- terser導入 ([`9d34140`](https://github.com/Ank-red/money-keeper/commit/9d34140))

## [0.0.4] - 2025-04-20

### ✨ 追加

- ルーティングの導入によるページごとのパスの付与、およびページごとのソースファイルを分割 ([`c9a0dee`](https://github.com/Ank-red/money-keeper/commit/c9a0dee))

### 🛠️ 変更・改善

- テーマモードが変わるときになめらかに変化するよう変更 ([`8dce8cf`](https://github.com/Ank-red/money-keeper/commit/8dce8cf))

### 📝 その他

- README更新 ([`ee4d2f5`](https://github.com/Ank-red/money-keeper/commit/ee4d2f5))

## [0.0.3] - 2025-04-20

### 📝 その他

- browserlistを別ファイル化 ([`03baeb7`](https://github.com/Ank-red/money-keeper/commit/03baeb7))
- README更新 ([`2edc44f`](https://github.com/Ank-red/money-keeper/commit/2edc44f))
- Svelte導入 ([`cc0212f`](https://github.com/Ank-red/money-keeper/commit/cc0212f))

## [0.0.2] - 2025-04-18

### ✨ 追加

- テーマカラーを設定する機能を実装 ([`874d915`](https://github.com/Ank-red/money-keeper/commit/874d915))

### 🐛 修正

- リポジトリページへのURLが正しく反映されないのを修正 ([`1f063e7`](https://github.com/Ank-red/money-keeper/commit/1f063e7))
- アプリについてのページが特定の画面サイズ以下で崩れる不具合を修正 ([`7e83ce4`](https://github.com/Ank-red/money-keeper/commit/7e83ce4))

### 📝 その他

- NPMパッケージ更新 ([`c6b018d`](https://github.com/Ank-red/money-keeper/commit/c6b018d))
- コード整理 ([`188bcbe`](https://github.com/Ank-red/money-keeper/commit/188bcbe))
- bodyタグが二重になっていたのを修正 ([`c8b90cc`](https://github.com/Ank-red/money-keeper/commit/c8b90cc))
- README更新 ([`3a1353f`](https://github.com/Ank-red/money-keeper/commit/3a1353f))

## [0.0.1-INIT] - 2025-04-17

### ✨ 追加

- 基本のページ、画面実装 ([`415afe7`](https://github.com/Ank-red/money-keeper/commit/415afe7))

### 📝 その他

- README更新 ([`990f2d1`](https://github.com/Ank-red/money-keeper/commit/990f2d1))
- NPMパッケージ更新 ([`b517eb9`](https://github.com/Ank-red/money-keeper/commit/b517eb9))
- CHANGELOG生成 ([`171e6b5`](https://github.com/Ank-red/money-keeper/commit/171e6b5))
- init Viteなどを導入などプロジェクト初期化 ([`c5304c2`](https://github.com/Ank-red/money-keeper/commit/c5304c2))
