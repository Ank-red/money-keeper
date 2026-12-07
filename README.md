# MoneyKeeper

<img src="README/img/readme_top.avif" width="100%">

Copyleft 🄯 [ANKRED](https://ank.red) All Rights Reversed.

## お金を前に差し出すのを辞めよう

企業によって積極的な (forward) 消費を促されることの多い現代社会にうんざりしていませんか？

本当に便利な世の中になったのでしょうか？

ポイントは本当にお得なんでしょうか？

QR コード決済は本当に便利なんでしょうか？

「オススメの情報」とやらは本当に必要なんでしょうか？

企業による過激なユーザーの囲い込み合戦に巻き込まれ、数多の情報や広告に踊らされるのにうんざりしたボクは、まずは真に必要な情報だけを表示するための家計簿を欲していました。

「**お金の情報管理を自由に、オープンにする**」ことが、MoneyKeeper の最終的な目標です。自分たちのお金は自分たちのものです。その情報をどのように扱うべきかは、自分たちで決定する権利があるはずです。

## アプローチと設計思想

各銀行口座やキャッシュレス決済事業者の多くは API をクローズドにしていますが、MoneyKeeper は以下のアプローチで「プライバシーを守りながら実用的な家計簿」を目指します。

- **ローカルファースト＆ゼロ知識:** データの正本（IndexedDB）とすべての解析・集計ロジックは端末内で完結させます。端末間同期やメール受信に Cloudflare を利用する場合も、中身を復号できない暗号文のみを扱う「純粋なブリッジ」に徹します。
- **現実的なデータ取り込み:** 手動入力や CSV インポートに加え、サービスから届く利用明細メールのローカル解析、公開 API（OAuth 認証）、IC カード（FeliCa）残高・履歴、Mobiry Days 等へ段階的に対応できる疎結合なアダプター設計を採用します。
- **複雑な振替の整理:** 「銀行口座 → デビットカード → IC カードチャージ」のような経由によるログの混雑を、生ログを保持したまま 1 つの取引として見やすく統合します。

もしこの考えに共感いただけるのであれば、ぜひあなたのアイデアを教えて下さい。MoneyKeeper が、あなたのお財布の番人 (Keeper) となれれば幸いです。

## 技術スタック

- **Frontend:** Svelte 5 / TypeScript / Vite / SCSS / BeerCSS (PWA)
- **Local DB:** IndexedDB (Dexie.js)
- **Runtime / Package Manager:** Bun
- **Sync & Mail Bridge (Optional):** Cloudflare Workers / Email Routing / D1 or R2 (E2EE)

## 開発環境の起動

```bash
bun install
bun run dev
```

## ステータス

このアプリは現在アルファ版として、主要機能の開発を進めています。いくつかの機能は未実装、または動作が不安定な場合があります。

詳細な開発状況や実装予定の機能については、[CONTRIBUTING.md](README/CONTRIBUTING.md)の機能リストをご確認ください。

## 開発メンバー

- [紅都由旅 (ANKRED)](https://akamachi.jp)
- 【AI】Gemini / Antigravity

## ライセンス

本プロジェクトは [GNU General Public License v3.0 (`GPL-3.0-only`)](./LICENSE) の下で公開されています。

## 更新履歴

[更新履歴](README/CHANGELOG.md)
