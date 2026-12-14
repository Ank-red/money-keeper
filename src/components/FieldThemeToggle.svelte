<script lang="ts">
  import { settingsState } from "../states/settingsState.svelte";

  const iconName = $derived(
    settingsState.resolvedThemeMode === "dark" ? "light_mode" : "dark_mode",
  );

  const handleToggle = () => {
    void settingsState.toggleLightDark();
  };
</script>

<button
  type="button"
  class="ripple circle fill"
  aria-label="テーマ切り替え"
  onclick={handleToggle}
>
  <i aria-hidden="true">{iconName}</i>
</button>
