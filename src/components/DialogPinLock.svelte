<script lang="ts">
  import { onMount } from "svelte";
  import { settingsState } from "../states/settingsState.svelte.ts";

  let pinInput = $state("");
  let errorMessage = $state<string | null>(null);
  let isVerifying = $state(false);
  let nowTickMs = $state(Date.now());
  let overlayEl = $state<HTMLDivElement | null>(null);
  let pinInputEl = $state<HTMLInputElement | null>(null);

  const lockoutRemainingSeconds = $derived(
    settingsState.getPinLockoutRemainingSeconds(nowTickMs),
  );
  const isLockedOut = $derived(lockoutRemainingSeconds > 0);

  onMount(() => {
    const timer = window.setInterval(() => {
      nowTickMs = Date.now();
    }, 500);

    // 表示直後に PIN 入力欄へフォーカスを移動する
    if (!isLockedOut) {
      pinInputEl?.focus();
    } else {
      overlayEl?.focus();
    }

    return () => {
      window.clearInterval(timer);
    };
  });

  // ロックアウト解除時に自動で入力欄へフォーカス復帰する
  $effect(() => {
    if (!isLockedOut && pinInputEl) {
      pinInputEl.focus();
    }
  });

  const handleKeydown = (event: KeyboardEvent) => {
    if (event.key !== "Tab" || !overlayEl) {
      return;
    }
    const focusables = Array.from(
      overlayEl.querySelectorAll<HTMLElement>(
        'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (!first || !last) {
      return;
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    nowTickMs = Date.now();
    if (
      isVerifying ||
      settingsState.getPinLockoutRemainingSeconds(nowTickMs) > 0
    ) {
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
      nowTickMs = Date.now();
      if (ok) {
        pinInput = "";
      } else {
        const remaining =
          settingsState.getPinLockoutRemainingSeconds(nowTickMs);
        errorMessage =
          remaining > 0
            ? `暗証番号の連続失敗によりロックされました。${remaining} 秒後に再試行してください。`
            : "暗証番号が一致しません。もう一度お試しください。";
      }
    } finally {
      isVerifying = false;
    }
  };
</script>

<div
  bind:this={overlayEl}
  class="pin-lock-overlay"
  role="dialog"
  aria-modal="true"
  aria-labelledby="pin-lock-heading"
  tabindex="-1"
  onkeydown={handleKeydown}
>
  <article class="pin-lock-card fill">
    <div class="pin-lock-icon">
      <i class="extra" aria-hidden="true">lock</i>
    </div>
    <h5 id="pin-lock-heading" class="bold no-margin">
      MoneyKeeper はロックされています
    </h5>
    <p class="no-margin pin-lock-subtitle">
      家計簿データへアクセスするには暗証番号（PIN）を入力してください。
    </p>

    <form class="pin-lock-form" onsubmit={handleSubmit} novalidate>
      {#if isLockedOut}
        <p class="error-text no-margin pin-lock-error" role="alert">
          <i aria-hidden="true">timer</i>
          <span>
            連続失敗のため一時ロック中です（残り {lockoutRemainingSeconds} 秒）
          </span>
        </p>
      {:else if errorMessage}
        <p class="error-text no-margin pin-lock-error" role="alert">
          <i aria-hidden="true">error</i>
          <span>{errorMessage}</span>
        </p>
      {/if}

      <div class="field label border no-margin">
        <input
          bind:this={pinInputEl}
          type="password"
          id="pin-lock-input"
          autocomplete="current-password"
          bind:value={pinInput}
          placeholder=" "
          disabled={isVerifying || isLockedOut}
        />
        <label for="pin-lock-input" class:active={pinInput.length > 0}>
          暗証番号（PIN）
        </label>
      </div>

      <button
        type="submit"
        class="primary max"
        disabled={isVerifying || isLockedOut}
      >
        <i aria-hidden="true">{isLockedOut ? "hourglass_top" : "lock_open"}</i>
        <span>
          {#if isLockedOut}
            ロック中（残り {lockoutRemainingSeconds} 秒）
          {:else if isVerifying}
            検証中...
          {:else}
            ロックを解除
          {/if}
        </span>
      </button>
    </form>
  </article>
</div>

<style>
  .pin-lock-overlay {
    position: fixed;
    inset: 0;
    z-index: 200;
    display: flex;
    justify-content: center;
    align-items: center;
    padding: 1.25rem;
    background-color: var(--surface);
  }

  .pin-lock-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.875rem;
    inline-size: min(92vw, 25rem);
    padding: 2rem 1.5rem;
    text-align: center;
  }

  .pin-lock-icon {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    inline-size: 4rem;
    block-size: 4rem;
    color: var(--on-primary-container);
    background-color: var(--primary-container);
    border-radius: 50%;
  }

  .pin-lock-subtitle {
    font-size: 0.9rem;
    opacity: 0.85;
  }

  .pin-lock-form {
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
    inline-size: 100%;
    margin-block-start: 0.5rem;
  }

  .pin-lock-error {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.875rem;
  }
</style>
