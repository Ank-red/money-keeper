<script lang="ts">
  import { settingsState } from "../states/settingsState.svelte";

  let pinInput = $state("");
  let errorMessage = $state<string | null>(null);
  let isVerifying = $state(false);

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (isVerifying) {
      return;
    }
    if (!pinInput.trim()) {
      errorMessage = "暗証番号を入力してください。";
      return;
    }

    isVerifying = true;
    errorMessage = null;
    try {
      const ok = await settingsState.unlockApp(pinInput);
      if (ok) {
        pinInput = "";
      } else {
        errorMessage = "暗証番号が一致しません。もう一度お試しください。";
      }
    } finally {
      isVerifying = false;
    }
  };
</script>

<div
  class="pin-lock-overlay"
  role="dialog"
  aria-modal="true"
  aria-labelledby="pin-lock-heading"
>
  <article class="pin-lock-card fill">
    <div class="pin-lock-icon">
      <i class="extra">lock</i>
    </div>
    <h5 id="pin-lock-heading" class="bold no-margin">
      MoneyKeeper はロックされています
    </h5>
    <p class="no-margin pin-lock-subtitle">
      家計簿データへアクセスするには暗証番号（PIN）を入力してください。
    </p>

    <form class="pin-lock-form" onsubmit={handleSubmit} novalidate>
      {#if errorMessage}
        <p class="error-text no-margin pin-lock-error" role="alert">
          <i>error</i>
          <span>{errorMessage}</span>
        </p>
      {/if}

      <div class="field label border no-margin">
        <input
          type="password"
          id="pin-lock-input"
          autocomplete="current-password"
          bind:value={pinInput}
          placeholder=" "
          disabled={isVerifying}
        />
        <label for="pin-lock-input" class:active={pinInput.length > 0}>
          暗証番号（PIN）
        </label>
      </div>

      <button type="submit" class="primary max" disabled={isVerifying}>
        <i>lock_open</i>
        <span>{isVerifying ? "検証中..." : "ロックを解除"}</span>
      </button>
    </form>
  </article>
</div>

<style lang="scss">
  .pin-lock-overlay {
    position: fixed;
    inset: 0;
    z-index: 200;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1.25rem;
    background-color: var(--surface);
  }

  .pin-lock-card {
    inline-size: min(92vw, 25rem);
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 0.875rem;
    padding: 2rem 1.5rem;
  }

  .pin-lock-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: 4rem;
    block-size: 4rem;
    border-radius: 50%;
    background-color: var(--primary-container);
    color: var(--on-primary-container);
  }

  .pin-lock-subtitle {
    font-size: 0.9rem;
    opacity: 0.85;
  }

  .pin-lock-form {
    inline-size: 100%;
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
    margin-block-start: 0.5rem;
  }

  .pin-lock-error {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    font-size: 0.875rem;
  }
</style>
