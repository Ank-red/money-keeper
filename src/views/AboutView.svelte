<script lang="ts">
  import assetsIconDeveloper from "../assets/developers/ade.svg";
  import assetsFavicon from "../assets/favicon.webp";

  const readmeHtml =
    typeof __APP_README_HTML__ === "string" ? __APP_README_HTML__ : "";
</script>

<section id="page-about" class="about-page">
  <div class="grid">
    <div class="s12">
      <article class="fill">
        <div class="row">
          <img class="circle large" src={assetsFavicon} alt="" />
          <div class="max about-meta">
            <h6 class="bold no-margin">
              {APP_TITLE} - {APP_VERSION}
            </h6>
            <div>{APP_DESCRIPTION}</div>
            <div>Copyleft 🄯 ANKRED All Rights Reversed.</div>
          </div>
        </div>
        <nav>
          <a
            href={APP_REPOSITORY_URL}
            class="button ripple"
            target="_blank"
            rel="noopener noreferrer"
          >
            リポジトリ
          </a>
        </nav>
      </article>
    </div>

    <!-- 開発者 -->
    <a
      href="https://akamachi.jp/"
      class="developer-card-link s12 m6 l6"
      target="_blank"
      rel="noopener noreferrer"
    >
      <article class="no-padding border wave developer-card">
        <div class="developer-card-inner">
          <img
            class="developer-avatar"
            src={assetsIconDeveloper}
            alt="ANKRED"
          />
          <div class="developer-info">
            <h6 class="bold no-margin">ANKRED</h6>
            <span>開発者</span>
          </div>
        </div>
      </article>
    </a>

    <div class="s12 m6 l6">
      <article class="fill contributor-card">
        <div class="row">
          <i class="circle large" aria-hidden="true">handshake</i>
          <div class="max">
            <h6 class="bold no-margin">協力者歓迎</h6>
          </div>
        </div>
      </article>
    </div>

    {#if readmeHtml}
      <div class="s12">
        <article class="border readme-guide-card">
          <header class="row no-margin readme-guide-header">
            <i aria-hidden="true">menu_book</i>
            <h5 class="max no-margin">使い方・概要ガイド</h5>
          </header>
          <hr class="medium" />
          <!-- __APP_README_HTML__ はビルド時に @ankred/toolkit-dev/readme でサニタイズ生成される -->
          <div class="readme-guide-body">
            {@html readmeHtml}
          </div>
        </article>
      </div>
    {/if}
  </div>
</section>

<style lang="scss">
  .about-page {
    min-inline-size: 0;
  }

  .about-meta {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    min-inline-size: 0;
  }

  .developer-card-link {
    display: block;
    color: inherit;
    text-decoration: none;
  }

  .developer-card {
    overflow: hidden;
    block-size: 100%;
  }

  .developer-card-inner {
    display: flex;
    align-items: center;
    block-size: 100%;
    border-radius: 0;
  }

  .developer-avatar {
    inline-size: 6rem;
    block-size: 100%;
    min-block-size: 6rem;
    object-fit: cover;
    border-radius: 0;
    flex-shrink: 0;
  }

  .developer-info {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    padding: 1rem;
    min-inline-size: 0;
    border-radius: 0;
  }

  .contributor-card {
    block-size: 100%;
    display: flex;
    align-items: center;
  }

  .readme-guide-card {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-inline-size: 0;
  }

  .readme-guide-header {
    padding: 0;
    min-block-size: auto;
    gap: 0.5rem;
  }

  .readme-guide-body {
    overflow-wrap: anywhere;
    line-height: 1.7;
    min-inline-size: 0;
  }

  .readme-guide-body :global(h1),
  .readme-guide-body :global(h2),
  .readme-guide-body :global(h3) {
    margin-block: 1rem 0.5rem;
  }

  .readme-guide-body :global(ul),
  .readme-guide-body :global(ol) {
    padding-inline-start: 1.5rem;
  }

  .readme-guide-body :global(img) {
    max-inline-size: 100%;
    block-size: auto;
    border-radius: 0.5rem;
  }

  .readme-guide-body :global(pre) {
    padding: 0.75rem;
    border-radius: 0.5rem;
    background-color: var(--surface-container-highest);
    overflow-x: auto;
  }
</style>
