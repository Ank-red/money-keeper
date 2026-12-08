<script lang="ts">
  import { PIN_PBKDF2_ITERATIONS, validatePinFormat } from "../../core/pinLock";
  import { settingsState } from "../../states/settingsState.svelte";

  let newPin = $state("");
  let newPinConfirm = $state("");

  let currentPin = $state("");
  let replacePin = $state("");
  let replacePinConfirm = $state("");

  let disablePinInput = $state("");

  let pinError = $state<string | null>(null);
  let pinMessage = $state<string | null>(null);
  let isProcessing = $state(false);

  const handleSetupPin = async (event: SubmitEvent) => {
    event.preventDefault();
    pinError = null;
    pinMessage = null;
    const formatErr = validatePinFormat(newPin);
    if (formatErr) {
      pinError = formatErr;
      return;
    }
    if (newPin !== newPinConfirm) {
      pinError = "確認用の暗証番号が一致しません。";
      return;
    }
    isProcessing = true;
    try {
      await settingsState.setupPin(newPin);
      newPin = "";
      newPinConfirm = "";
      pinMessage = "暗証番号（PIN）ロックを設定しました。";
    } catch (err) {
      pinError =
        err instanceof Error ? err.message : "PIN の設定に失敗しました。";
    } finally {
      isProcessing = false;
    }
  };

  const handleChangePin = async (event: SubmitEvent) => {
    event.preventDefault();
    pinError = null;
    pinMessage = null;
    const formatErr = validatePinFormat(replacePin);
    if (formatErr) {
      pinError = formatErr;
      return;
    }
    if (replacePin !== replacePinConfirm) {
      pinError = "新しい暗証番号（確認）が一致しません。";
      return;
    }
    isProcessing = true;
    try {
      const ok = await settingsState.changePin(currentPin, replacePin);
      if (!ok) {
        const remaining = settingsState.getPinLockoutRemainingSeconds();
        pinError =
          remaining > 0
            ? `連続失敗により一時ロック中です（残り ${remaining} 秒）。`
            : "現在の暗証番号が正しくありません。";
        return;
      }
      currentPin = "";
      replacePin = "";
      replacePinConfirm = "";
      pinMessage = "暗証番号を更新しました。";
    } catch (err) {
      pinError =
        err instanceof Error ? err.message : "PIN の変更に失敗しました。";
    } finally {
      isProcessing = false;
    }
  };

  const handleDisablePin = async (event: SubmitEvent) => {
    event.preventDefault();
    pinError = null;
    pinMessage = null;
    isProcessing = true;
    try {
      const ok = await settingsState.disablePin(disablePinInput);
      if (!ok) {
        const remaining = settingsState.getPinLockoutRemainingSeconds();
        pinError =
          remaining > 0
            ? `連続失敗により一時ロック中です（残り ${remaining} 秒）。`
            : "現在の暗証番号が正しくありません。";
        return;
      }
      disablePinInput = "";
      pinMessage = "暗証番号（PIN）ロックを解除・削除しました。";
    } finally {
      isProcessing = false;
    }
  };
</script>

<article class="no-margin settings-section">
  <div class="row wrap no-margin">
    <h5 class="max no-margin">セキュリティ（暗証番号 PIN ロック）</h5>
    {#if settingsState.hasPinConfigured}
      <button
        type="button"
        class="border small"
        onclick={() => settingsState.lockNow()}
      >
        <i aria-hidden="true">lock</i>
        <span>今すぐ画面をロック</span>
      </button>
    {/if}
  </div>
  <hr class="medium" />

  <p class="no-margin small-text">
    Web Crypto API の PBKDF2-HMAC-SHA-256（16 バイトランダムソルト・{PIN_PBKDF2_ITERATIONS.toLocaleString()}
    回反復）により端末内で暗号学的に保護します。
  </p>

  {#if pinError}
    <p class="error-text no-margin" role="alert">{pinError}</p>
  {/if}
  {#if pinMessage}
    <p class="primary-text no-margin">{pinMessage}</p>
  {/if}

  {#if !settingsState.hasPinConfigured}
    <form
      class="grid no-margin"
      onsubmit={(e) => void handleSetupPin(e)}
      novalidate
    >
      <div class="s12 m5">
        <div class="field label border no-margin">
          <input
            type="password"
            id="pin-setup-input"
            bind:value={newPin}
            placeholder=" "
          />
          <label for="pin-setup-input" class:active={newPin.length > 0}>
            新しい暗証番号（4〜32文字）
          </label>
        </div>
      </div>
      <div class="s12 m5">
        <div class="field label border no-margin">
          <input
            type="password"
            id="pin-setup-confirm"
            bind:value={newPinConfirm}
            placeholder=" "
          />
          <label
            for="pin-setup-confirm"
            class:active={newPinConfirm.length > 0}
          >
            確認用にもう一度入力
          </label>
        </div>
      </div>
      <div class="s12 m2 row middle-align">
        <button type="submit" class="primary max" disabled={isProcessing}>
          設定する
        </button>
      </div>
    </form>
  {:else}
    <div class="pin-forms-wrap">
      <form
        class="grid no-margin"
        onsubmit={(e) => void handleChangePin(e)}
        novalidate
      >
        <div class="s12 m3">
          <div class="field label border no-margin">
            <input
              type="password"
              id="pin-current-input"
              bind:value={currentPin}
              placeholder=" "
            />
            <label for="pin-current-input" class:active={currentPin.length > 0}>
              現在の PIN
            </label>
          </div>
        </div>
        <div class="s12 m3">
          <div class="field label border no-margin">
            <input
              type="password"
              id="pin-replace-input"
              bind:value={replacePin}
              placeholder=" "
            />
            <label for="pin-replace-input" class:active={replacePin.length > 0}>
              新しい PIN
            </label>
          </div>
        </div>
        <div class="s12 m4">
          <div class="field label border no-margin">
            <input
              type="password"
              id="pin-replace-confirm"
              bind:value={replacePinConfirm}
              placeholder=" "
            />
            <label
              for="pin-replace-confirm"
              class:active={replacePinConfirm.length > 0}
            >
              新しい PIN（確認）
            </label>
          </div>
        </div>
        <div class="s12 m2 row middle-align">
          <button type="submit" class="primary max" disabled={isProcessing}>
            PIN 変更
          </button>
        </div>
      </form>

      <form
        class="row wrap no-margin disable-form"
        onsubmit={(e) => void handleDisablePin(e)}
        novalidate
      >
        <div class="field label border no-margin max">
          <input
            type="password"
            id="pin-disable-input"
            bind:value={disablePinInput}
            placeholder=" "
          />
          <label
            for="pin-disable-input"
            class:active={disablePinInput.length > 0}
          >
            PIN ロックを解除する場合は現在の PIN を入力
          </label>
        </div>
        <button type="submit" class="error" disabled={isProcessing}>
          <i aria-hidden="true">no_encryption</i>
          <span>PIN を解除</span>
        </button>
      </form>
    </div>
  {/if}
</article>

<style lang="scss">
  .settings-section {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .pin-forms-wrap {
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
  }

  .disable-form {
    gap: 0.75rem;
  }
</style>
