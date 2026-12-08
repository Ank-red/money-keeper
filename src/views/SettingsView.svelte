<script lang="ts">
  import ColorPicker from "svelte-awesome-color-picker";
  import BackupSection from "../components/settings/BackupSection.svelte";
  import CategoriesAndBudgetsSection from "../components/settings/CategoriesAndBudgetsSection.svelte";
  import MenuLayoutSection from "../components/settings/MenuLayoutSection.svelte";
  import PasskeyBridgeSection from "../components/settings/PasskeyBridgeSection.svelte";
  import PinLockSection from "../components/settings/PinLockSection.svelte";
  import type { ReducedMotionSetting, ThemeModeSetting } from "../core/types";
  import {
    settingsState,
    THEME_COLOR_PRESETS,
  } from "../states/settingsState.svelte";

  const themeModeOptions: readonly {
    value: ThemeModeSetting;
    label: string;
    icon: string;
  }[] = [
    { value: "auto", label: "デバイス連動", icon: "brightness_auto" },
    { value: "light", label: "ライト", icon: "light_mode" },
    { value: "dark", label: "ダーク", icon: "dark_mode" },
  ];

  const reducedMotionOptions: readonly {
    value: ReducedMotionSetting;
    label: string;
  }[] = [
    { value: "auto", label: "デバイス連動" },
    { value: "on", label: "オン（動きを軽減）" },
    { value: "off", label: "オフ" },
  ];

  // ColorPicker との双方向バインディング用ローカル値と開閉状態
  let pickerHex = $state(settingsState.themeColor);
  let isColorPickerOpen = $state(false);
  let pickerAnchorElement = $state<HTMLDivElement | null>(null);

  // カスタム CSS エディタ状態
  let customCssInput = $state(settingsState.customCss);
  let cssWarnings = $state<string[]>([]);
  let cssStatusMessage = $state<string | null>(null);

  $effect(() => {
    pickerHex = settingsState.themeColor;
  });

  $effect(() => {
    customCssInput = settingsState.customCss;
  });

  const handleColorInput = (event: { hex: string | null }) => {
    if (event.hex && event.hex !== settingsState.themeColor) {
      void settingsState.setThemeColor(event.hex);
    }
  };

  const toggleColorPicker = () => {
    isColorPickerOpen = !isColorPickerOpen;
  };

  const handleWindowClick = (event: MouseEvent) => {
    if (!isColorPickerOpen || !pickerAnchorElement) {
      return;
    }
    if (
      event.target instanceof Node &&
      !pickerAnchorElement.contains(event.target)
    ) {
      isColorPickerOpen = false;
    }
  };

  const handleWindowKeydown = (event: KeyboardEvent) => {
    if (isColorPickerOpen && event.key === "Escape") {
      isColorPickerOpen = false;
    }
  };

  const handleApplyCustomCss = async () => {
    const res = await settingsState.setCustomCss(customCssInput);
    customCssInput = res.css;
    cssWarnings = res.warnings;
    cssStatusMessage =
      res.removedCount > 0
        ? `安全でない記述（${res.removedCount} 箇所）を自動除去した上で適用しました。`
        : "カスタム CSS を適用・保存しました。";
  };

  const handleClearCustomCss = async () => {
    customCssInput = "";
    cssWarnings = [];
    await settingsState.setCustomCss("");
    cssStatusMessage = "カスタム CSS をクリアしました。";
  };
</script>

<svelte:window onclick={handleWindowClick} onkeydown={handleWindowKeydown} />

<section id="page-settings" class="settings-page">
  <h3 class="center-align no-margin">設定</h3>

  <article class="no-margin">
    <h5 class="no-margin">テーマカラー</h5>
    <hr class="medium" />
    <div class="row wrap no-margin color-controls">
      <div class="color-picker-anchor" bind:this={pickerAnchorElement}>
        <button
          type="button"
          class="ripple primary"
          aria-expanded={isColorPickerOpen}
          onclick={toggleColorPicker}
        >
          <i aria-hidden="true">palette</i>
          <span>色選択</span>
        </button>
        <menu
          class="no-wrap transparent color-picker"
          class:active={isColorPickerOpen}
        >
          <ColorPicker
            bind:hex={pickerHex}
            isDialog={false}
            textInputModes={["hex"]}
            position="responsive"
            onInput={handleColorInput}
          />
        </menu>
      </div>

      {#each THEME_COLOR_PRESETS as color (color.hex)}
        <button
          type="button"
          class="ripple border circle large-text"
          class:fill={settingsState.themeColor.toLowerCase() ===
            color.hex.toLowerCase()}
          aria-label={`テーマカラーを${color.name}に変更`}
          onclick={() => void settingsState.setThemeColor(color.hex)}
        >
          {color.emoji}
          <div class="tooltip">{color.name}</div>
        </button>
      {/each}
    </div>
  </article>

  <article class="no-margin">
    <h5 class="no-margin">テーマモード</h5>
    <hr class="medium" />
    <nav class="group connected no-margin" aria-label="テーマモード設定">
      {#each themeModeOptions as option (option.value)}
        <button
          type="button"
          class="max"
          class:active={settingsState.themeMode === option.value}
          aria-pressed={settingsState.themeMode === option.value}
          onclick={() => void settingsState.setThemeMode(option.value)}
        >
          <i aria-hidden="true">{option.icon}</i>
          <span>{option.label}</span>
        </button>
      {/each}
    </nav>
  </article>

  <article class="no-margin">
    <h5 class="no-margin">アクセシビリティ（動きの軽減）</h5>
    <hr class="medium" />
    <nav class="group connected no-margin" aria-label="動きの軽減設定">
      {#each reducedMotionOptions as option (option.value)}
        <button
          type="button"
          class="max"
          class:active={settingsState.reducedMotion === option.value}
          aria-pressed={settingsState.reducedMotion === option.value}
          onclick={() => void settingsState.setReducedMotion(option.value)}
        >
          <span>{option.label}</span>
        </button>
      {/each}
    </nav>
  </article>

  <article class="no-margin custom-css-section">
    <h5 class="no-margin">カスタム CSS</h5>
    <hr class="medium" />
    <p class="no-margin small-text">
      `@import`、`javascript:`、`expression(`、外部 `url(...)`
      等の危険な構文は自動的に除去されます。
    </p>

    {#if cssStatusMessage}
      <p class="primary-text no-margin small-text">{cssStatusMessage}</p>
    {/if}

    {#if cssWarnings.length > 0}
      <ul class="no-margin error-text small-text">
        {#each cssWarnings as warn (warn)}
          <li>{warn}</li>
        {/each}
      </ul>
    {/if}

    <div class="field textarea label border no-margin">
      <textarea
        id="custom-css-editor"
        rows="5"
        bind:value={customCssInput}
        placeholder=" "></textarea>
      <label for="custom-css-editor" class:active={customCssInput.length > 0}>
        カスタム CSS
      </label>
    </div>

    <nav class="right-align no-margin">
      <button
        type="button"
        class="transparent link"
        onclick={() => void handleClearCustomCss()}
      >
        クリア
      </button>
      <button
        type="button"
        class="primary"
        onclick={() => void handleApplyCustomCss()}
      >
        <i aria-hidden="true">css</i>
        <span>サニタイズして適用</span>
      </button>
    </nav>
  </article>

  <MenuLayoutSection />
  <CategoriesAndBudgetsSection />
  <BackupSection />
  <PasskeyBridgeSection />
  <PinLockSection />
</section>

<style lang="scss">
  .settings-page {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }

  .color-controls {
    gap: 0.5rem;
  }

  .color-picker-anchor {
    position: relative;
    display: inline-flex;
  }

  .color-picker {
    padding: 0;
    box-shadow: none;
    overflow: visible;
    max-block-size: none;
    --focus-color: var(--primary);
    --cp-bg-color: var(--surface-container);
    --cp-border-color: var(--outline-variant);
    --cp-text-color: var(--on-surface);
    --cp-input-color: var(--surface);
  }

  .custom-css-section {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
</style>
