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

  // ColorPicker との双方向バインディング用ローカル値
  let pickerHex = $state(settingsState.themeColor);

  $effect(() => {
    pickerHex = settingsState.themeColor;
  });

  const handleColorInput = (event: { hex: string | null }) => {
    if (event.hex && event.hex !== settingsState.themeColor) {
      void settingsState.setThemeColor(event.hex);
    }
  };
</script>

<section id="page-settings">
  <h2 class="center-align">設定</h2>

  <article>
    <h5>テーマカラー</h5>
    <hr class="medium" />
    <div class="row wrap color-controls">
      <button type="button" class="ripple active">
        <i>palette</i>
        <span>色選択</span>
        <menu class="no-wrap transparent color-picker">
          <ColorPicker
            bind:hex={pickerHex}
            isDialog={false}
            textInputModes={["hex"]}
            position="responsive"
            onInput={handleColorInput}
          />
        </menu>
      </button>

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

  <article>
    <h5>テーマモード</h5>
    <hr class="medium" />
    <nav class="group connected" aria-label="テーマモード設定">
      {#each themeModeOptions as option (option.value)}
        <button
          type="button"
          class="max"
          class:fill={settingsState.themeMode === option.value}
          class:border={settingsState.themeMode !== option.value}
          aria-pressed={settingsState.themeMode === option.value}
          onclick={() => void settingsState.setThemeMode(option.value)}
        >
          <i>{option.icon}</i>
          <span>{option.label}</span>
        </button>
      {/each}
    </nav>
  </article>

  <article>
    <h5>アクセシビリティ（動きの軽減）</h5>
    <hr class="medium" />
    <nav class="group connected" aria-label="動きの軽減設定">
      {#each reducedMotionOptions as option (option.value)}
        <button
          type="button"
          class="max"
          class:fill={settingsState.reducedMotion === option.value}
          class:border={settingsState.reducedMotion !== option.value}
          aria-pressed={settingsState.reducedMotion === option.value}
          onclick={() => void settingsState.setReducedMotion(option.value)}
        >
          <span>{option.label}</span>
        </button>
      {/each}
    </nav>
  </article>
</section>

<style>
  .color-controls {
    gap: 0.5rem;
  }

  .color-picker {
    --focus-color: var(--primary);
    --cp-bg-color: var(--surface-container);
    --cp-border-color: transparent;
    --cp-text-color: var(--on-surface);
    --cp-input-color: var(--surface);
  }
</style>
