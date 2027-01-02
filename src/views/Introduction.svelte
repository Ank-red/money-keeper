<script lang="ts">
  import { Icon } from "aquarim/svelte";
  import Img01 from "../assets/introduction/01.webp";
  import Img02 from "../assets/introduction/02.webp";
  import { DEFAULT_HOME_PAGE_SLUG } from "../core/types.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";
  import { routerState } from "../states/routerState.svelte.ts";

  const getStart = () => {
    const targetPath = ledgerState.initialized
      ? ledgerState.getDefaultHomePagePath()
      : `pages/${DEFAULT_HOME_PAGE_SLUG}`;
    routerState.navigate(targetPath);
  };
</script>

<section id="page-introduction" class="intro-page">
  <h2 class="no-margin">お財布を守るアプリ「MoneyKeeper」</h2>

  <article class="no-padding no-margin intro-card">
    <div class="grid no-space">
      <div class="l6 m4 s12 intro-media-wrap">
        <img class="responsive intro-media" src={Img01} alt="" />
      </div>
      <div class="l6 m8 s12">
        <div class="padding large-text large-line">
          <h3>お金を前に差し出すのを辞めよう</h3>
          <hr class="medium" />
          <p>
            企業によって
            <span class="primary no-round tiny-padding">積極的な (forward)</span
            >
            消費を促されることの多い現代社会にうんざりしていませんか？
          </p>
          <p class="bold">本当に便利な世の中になったのでしょうか？</p>
          <p class="bold">ポイントは本当にお得なんでしょうか？</p>
          <p class="bold">QRコード決済は本当に便利なんでしょうか？</p>
          <p class="bold">
            「オススメの情報」とやらは本当に必要なんでしょうか？
          </p>
          <p>
            企業による過激なユーザーの囲い込み合戦に巻き込まれ、
            数多の情報や広告に踊らされるのにうんざりしたボクは、
            まずは真に必要な情報だけを表示するための家計簿を欲していました
          </p>
        </div>
      </div>
    </div>
  </article>

  <article class="no-padding no-margin intro-card">
    <div class="grid no-space">
      <div class="l6 m8 s12">
        <div class="padding large-text large-line">
          <h3>本当の使いやすさを目指して</h3>
          <hr class="medium" />
          <p>
            各銀行口座やキャッシュレス決済事業者などは、
            APIをクローズドにし、営利目的のために独占していますので、
            自動取得をすることは難しいです。
            しかし、手動で入力する前提であれば、自作することは可能だと考えました
          </p>
          <p>
            また、MoneyF……某有名家計簿アプリからのCSVをインポートする機能を備えれば、
            自動連携したデータを手動で持ってくることも可能になるはずです
          </p>
          <p>
            お金の情報管理を自由に、オープンにすることが、
            MoneyKeeperの最終的な目標です。 自分たちのお金は自分たちのものです。
            その情報をどのように扱うべきかは、自分たちで決定する権利があるはずです
          </p>
        </div>
      </div>
      <div class="l6 m4 s12 intro-media-wrap">
        <img class="responsive intro-media" src={Img02} alt="" />
      </div>
    </div>
  </article>

  <article class="center-align large-text no-margin">
    <p>
      もしこの考えに共感いただけるのであれば、
      ぜひあなたのアイデアを教えて下さい
    </p>
    <p>
      MoneyKeeperが、あなたの
      <span class="primary no-round tiny-padding">お財布の番人 (Keeper)</span>
      となれれば幸いです
    </p>
  </article>

  <article class="fill large-text center-align no-margin intro-cta">
    <div class="intro-cta-inner">
      <Icon name="wallet" size="2.4rem" />
      <h3 class="no-margin">デモアプリを公開中です</h3>
      <p class="no-margin">
        開発中のため、未実装の機能や重大な不具合があります
      </p>
      <nav class="center-align no-margin">
        <button type="button" class="primary" onclick={getStart}>
          <span>わかった、使ってみる</span>
          <Icon name="arrow_right_alt" />
        </button>
      </nav>
    </div>
  </article>
</section>

<style>
  .intro-page {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }

  .intro-card {
    overflow: hidden;
  }

  .intro-media-wrap {
    border-radius: 0;
  }

  .intro-media {
    inline-size: 100%;
    block-size: 100%;
    object-fit: cover;
    border-radius: 0;
  }

  .intro-cta {
    display: flex;
    justify-content: center;
    align-items: center;
    padding: 3rem 1.5rem;
  }

  .intro-cta-inner {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.75rem;
  }
</style>
