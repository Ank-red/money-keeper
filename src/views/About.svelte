<script lang="ts">
  import { AboutPanel, Icon } from "aquarim/svelte";
  import assetsIconDeveloper from "../assets/developers/ade.svg";
  import assetsFavicon from "../assets/favicon.webp";
  import type { RawChangelogRelease } from "../core/changelog.ts";
  import { buildAquarimReleaseNotes } from "../core/changelog.ts";

  const readmeHtml =
    typeof __APP_README_HTML__ === "string" ? __APP_README_HTML__ : "";
  const releases = buildAquarimReleaseNotes(
    Array.isArray(__APP_CHANGELOG__)
      ? (__APP_CHANGELOG__ as readonly RawChangelogRelease[])
      : [],
  );
</script>

<section id="page-about" class="about-page">
  <div class="grid">
    <div class="s12">
      <AboutPanel
        appName={APP_TITLE}
        version={APP_VERSION}
        description={`${APP_DESCRIPTION} — Copyleft 🄯 ANKRED All Rights Reversed.`}
        license={APP_LICENSE}
        author={APP_AUTHOR_NAME}
        authorUrl={APP_AUTHOR_URL}
        repositoryUrl={APP_REPOSITORY_URL}
        iconSrc={assetsFavicon}
        {releases}
      />
    </div>

    <!-- 開発者 -->
    <a
      href="https://ank.red/"
      class="developer-card-link s12 m6 l6"
      target="_blank"
      rel="noopener noreferrer"
    >
      <article class="no-padding border developer-card">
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
          <Icon name="handshake" size="2rem" />
          <div class="max">
            <h6 class="bold no-margin">協力者歓迎</h6>
          </div>
        </div>
      </article>
    </div>

    {#if readmeHtml}
      <div class="s12">
        <article class="border readme-guide-card">
          <div class="row">
            <Icon name="menu_book" />
            <h5 class="max no-margin">使い方・概要ガイド</h5>
          </div>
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

<style>
  .about-page {
    min-inline-size: 0;
  }

  .developer-card-link {
    display: block;
    text-decoration: none;
    color: inherit;
  }

  .developer-card {
    block-size: 100%;
    overflow: hidden;
  }

  .developer-card-inner {
    display: flex;
    align-items: center;
    block-size: 100%;
    border-radius: 0;
  }

  .developer-avatar {
    flex-shrink: 0;
    inline-size: 6rem;
    block-size: 100%;
    min-block-size: 6rem;
    object-fit: cover;
    border-radius: 0;
  }

  .developer-info {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    min-inline-size: 0;
    padding: 1rem;
    border-radius: 0;
  }

  .contributor-card {
    display: flex;
    align-items: center;
    block-size: 100%;
  }

  .readme-guide-card {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-inline-size: 0;
  }

  .readme-guide-body {
    min-inline-size: 0;
    line-height: 1.7;
    overflow-wrap: anywhere;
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
    overflow-x: auto;
    background-color: var(--surface-container-highest);
    border-radius: 0.5rem;
  }
</style>
