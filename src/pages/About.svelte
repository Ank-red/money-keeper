<script lang="ts">
  import assetsIconDeveloper from "../assets/developers/ade.svg";
  import assetsFavicon from "../assets/favicon.webp";
</script>

<section id="page-about">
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
          <i class="circle large">handshake</i>
          <div class="max">
            <h6 class="bold no-margin">協力者歓迎</h6>
          </div>
        </div>
      </article>
    </div>
  </div>
</section>

<style lang="scss">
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
</style>
