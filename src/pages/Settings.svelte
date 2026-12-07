<script lang="ts">
  import ColorPicker from "svelte-awesome-color-picker";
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

  $effect(() => {
    pickerHex = settingsState.themeColor;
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
          <i>palette</i>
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
          <i>{option.icon}</i>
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
</style>
