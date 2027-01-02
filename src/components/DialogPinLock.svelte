<script lang="ts">
  import { Button, Callout, Card, Icon, TextInput } from "aquarim/svelte";
  import { onMount } from "svelte";
  import { settingsState } from "../states/settingsState.svelte.ts";

  let pinInput = $state("");
  let errorMessage = $state<string | null>(null);
  let isVerifying = $state(false);
  let nowTickMs = $state(Date.now());
  let overlayEl = $state<HTMLDivElement | null>(null);

  const lockoutRemainingSeconds = $derived(
    settingsState.getPinLockoutRemainingSeconds(nowTickMs),
  );
  const isLockedOut = $derived(lockoutRemainingSeconds > 0);

  onMount(() => {
    const timer = window.setInterval(() => {
      nowTickMs = Date.now();
    }, 500);

    const firstInput = overlayEl?.querySelector<HTMLInputElement>("input");
    if (!isLockedOut && firstInput) {
      firstInput.focus();
    } else {
      overlayEl?.focus();
    }

    return () => {
      window.clearInterval(timer);
    };
  });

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
>
  <div class="pin-lock-card-wrap">
    <Card variant="filled">
      <div class="pin-lock-card">
        <div class="pin-lock-icon">
          <Icon name="lock" size="2rem" />
        </div>
        <h2 id="pin-lock-heading" class="pin-lock-heading">
          MoneyKeeper はロックされています
        </h2>
        <p class="pin-lock-subtitle">
          家計簿データへアクセスするには暗証番号（PIN）を入力してください。
        </p>

        <form class="pin-lock-form" onsubmit={handleSubmit} novalidate>
          {#if isLockedOut}
            <Callout tone="error" icon="timer">
              連続失敗のため一時ロック中です（残り {lockoutRemainingSeconds} 秒）
            </Callout>
          {:else if errorMessage}
            <Callout tone="error">
              {errorMessage}
            </Callout>
          {/if}

          <TextInput
            type="password"
            label="暗証番号（PIN）"
            autocomplete="current-password"
            bind:value={pinInput}
            disabled={isVerifying || isLockedOut}
          />

          <Button
            type="submit"
            variant="filled"
            full
            icon={isLockedOut ? "hourglass_top" : "lock_open"}
            loading={isVerifying}
            disabled={isVerifying || isLockedOut}
          >
            {#if isLockedOut}
              ロック中（残り {lockoutRemainingSeconds} 秒）
            {:else if isVerifying}
              検証中...
            {:else}
              ロックを解除
            {/if}
          </Button>
        </form>
      </div>
    </Card>
  </div>
</div>

<style>
  .pin-lock-overlay {
    position: fixed;
    inset: 0;
    z-index: var(--aq-z-dialog);
    display: flex;
    justify-content: center;
    align-items: center;
    padding: 1.25rem;
    background-color: var(--surface);
  }

  .pin-lock-card-wrap {
    inline-size: min(92vw, 25rem);
  }

  .pin-lock-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.75rem;
    padding: 0.75rem 0.25rem;
    text-align: center;
  }

  .pin-lock-heading {
    margin: 0;
    font-size: 1.15rem;
    font-weight: 700;
  }

  .pin-lock-icon {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    inline-size: 3.75rem;
    block-size: 3.75rem;
    color: var(--on-primary-container);
    background-color: var(--primary-container);
    border-radius: 50%;
  }

  .pin-lock-subtitle {
    margin: 0;
    font-size: 0.88rem;
    color: var(--on-surface-variant);
  }

  .pin-lock-form {
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
    inline-size: 100%;
    margin-block-start: 0.25rem;
    text-align: start;
  }
</style>
