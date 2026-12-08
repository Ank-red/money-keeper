<script lang="ts">
  import {
    ANKRED_PASSKEY_DEFAULT_RP_ID,
    type AnkredEncryptedSummaryEnvelopeV1,
    type AnkredPasskeyMeta,
    buildMoneyKeeperSummaryPayload,
    clearSavedPasskeyMeta,
    encryptMoneyKeeperSummaryEnvelope,
    evaluateAnkredPasskeyPrf,
    generatePasskeyPrfSalt,
    isWebAuthnAvailable,
    loadSavedPasskeyMeta,
    type MoneyKeeperSummaryPayloadV1,
    registerAnkredPasskey,
    resolvePasskeyRpId,
  } from "../../core/passkeySummaryBridge";
  import { ledgerState } from "../../states/ledgerState.svelte";

  const webAuthnSupported = isWebAuthnAvailable();
  const effectiveRpId = resolvePasskeyRpId();

  let passkeyMeta = $state<AnkredPasskeyMeta | null>(loadSavedPasskeyMeta());
  let includePasskeyWrap = $state(true);
  let passphraseInput = $state("");
  let passphraseConfirmInput = $state("");

  let isBusy = $state(false);
  let bridgeError = $state<string | null>(null);
  let bridgeStatus = $state<string | null>(null);
  let generatedEnvelopeJson = $state<string | null>(null);
  let generatedEnvelope = $state<AnkredEncryptedSummaryEnvelopeV1 | null>(null);
  let generatedSummaryPreview = $state<MoneyKeeperSummaryPayloadV1 | null>(
    null,
  );

  const handleRegisterPasskey = async () => {
    bridgeError = null;
    bridgeStatus = null;
    isBusy = true;
    try {
      const registered = await registerAnkredPasskey({ rpId: effectiveRpId });
      passkeyMeta = registered;
      bridgeStatus = registered.prfSupported
        ? `共通パスキー（RP ID: ${registered.rpId} / PRF 対応）を登録しました。`
        : `パスキー（RP ID: ${registered.rpId}）を登録しましたが、この端末では PRF 拡張が無効のためリカバリパスフレーズ経路と併用してください。`;
    } catch (err) {
      bridgeError =
        err instanceof Error ? err.message : "パスキーの登録に失敗しました。";
    } finally {
      isBusy = false;
    }
  };

  const handleClearPasskey = () => {
    clearSavedPasskeyMeta();
    passkeyMeta = null;
    bridgeError = null;
    bridgeStatus = "登録済みパスキー参照をこの端末から解除しました。";
  };

  const handleGenerateSummary = async (event: SubmitEvent) => {
    event.preventDefault();
    if (isBusy) {
      return;
    }
    bridgeError = null;
    bridgeStatus = null;

    const usePrf = Boolean(
      includePasskeyWrap && passkeyMeta?.prfSupported && webAuthnSupported,
    );
    const hasPassphrase = passphraseInput.length > 0;

    if (!usePrf && !hasPassphrase) {
      bridgeError =
        "リカバリパスフレーズを入力するか、PRF 対応パスキーを登録・有効化してください。";
      return;
    }

    if (hasPassphrase) {
      if (passphraseInput.length < 8) {
        bridgeError = "リカバリパスフレーズは 8 文字以上で設定してください。";
        return;
      }
      if (passphraseInput !== passphraseConfirmInput) {
        bridgeError = "確認用のリカバリパスフレーズが一致しません。";
        return;
      }
    }

    isBusy = true;
    try {
      const payload = buildMoneyKeeperSummaryPayload({
        accounts: ledgerState.accounts,
        transactions: ledgerState.transactions,
        categories: ledgerState.categories,
        budgets: ledgerState.budgets,
        yearMonth: ledgerState.selectedYearMonth,
      });

      let webAuthnPrf:
        | {
            rpId: string;
            credentialId: string;
            prfSalt: Uint8Array;
            prfSecret: Uint8Array;
          }
        | undefined;

      if (usePrf && passkeyMeta) {
        const prfSalt = generatePasskeyPrfSalt();
        const prfSecret = await evaluateAnkredPasskeyPrf(
          passkeyMeta.credentialId,
          prfSalt,
          passkeyMeta.rpId,
        );
        webAuthnPrf = {
          rpId: passkeyMeta.rpId,
          credentialId: passkeyMeta.credentialId,
          prfSalt,
          prfSecret,
        };
      }

      const envelope = await encryptMoneyKeeperSummaryEnvelope(payload, {
        passphrase: hasPassphrase ? passphraseInput : undefined,
        webAuthnPrf,
      });

      generatedEnvelope = envelope;
      generatedEnvelopeJson = JSON.stringify(envelope, null, 2);
      generatedSummaryPreview = payload;
      passphraseInput = "";
      passphraseConfirmInput = "";
      bridgeStatus = `E2EE 暗号化サマリー（${envelope.keyWraps.length} 経路ラップ / ${generatedEnvelopeJson.length.toLocaleString()} bytes）を生成しました。`;
    } catch (err) {
      bridgeError =
        err instanceof Error
          ? err.message
          : "E2EE サマリーの生成に失敗しました。";
    } finally {
      isBusy = false;
    }
  };

  const handleDownloadSummary = () => {
    if (!generatedEnvelopeJson) {
      return;
    }
    const blob = new Blob([generatedEnvelopeJson], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    try {
      const anchor = document.createElement("a");
      const stamp = new Date().toISOString().slice(0, 10);
      anchor.href = url;
      anchor.download = `money-keeper-${ledgerState.selectedYearMonth}-${stamp}.mk-summary.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
    bridgeStatus = "`.mk-summary.json` をダウンロードしました。";
  };

  const handleCopySummary = async () => {
    if (!generatedEnvelopeJson) {
      return;
    }
    try {
      await navigator.clipboard.writeText(generatedEnvelopeJson);
      bridgeStatus = "E2EE サマリー JSON をクリップボードへコピーしました。";
    } catch {
      bridgeError = "クリップボードへのコピーに失敗しました。";
    }
  };
</script>

<article class="no-margin settings-section">
  <div class="row wrap no-margin">
    <h5 class="max no-margin">ANKRED Passkey &amp; E2EE サマリーブリッジ</h5>
    <span class="chip small">
      RP ID: {effectiveRpId}
    </span>
  </div>
  <hr class="medium" />

  <p class="no-margin small-text">
    生取引ログ・個別加盟店名・メモを一切含めない最小財務サマリー（総資産・当月収支・主要予算・固定費候補のみ）を
    AES-256-GCM でゼロ知識暗号化し、ANKRED アプリ間（unirk
    等）へ安全に連携できます。
  </p>

  {#if bridgeError}
    <p class="error-text no-margin" role="alert">{bridgeError}</p>
  {/if}
  {#if bridgeStatus}
    <p class="primary-text no-margin">{bridgeStatus}</p>
  {/if}

  <!-- 1. ank.red 共通パスキー登録 -->
  <article class="fill no-margin passkey-box">
    <div class="row wrap no-margin">
      <div class="max passkey-meta">
        <div class="bold">
          1. {ANKRED_PASSKEY_DEFAULT_RP_ID} 共通パスキー（WebAuthn PRF）
        </div>
        <div class="small-text">
          {#if !webAuthnSupported}
            このブラウザは WebAuthn
            パスキーに未対応です。下の「リカバリパスフレーズ」のみで E2EE
            サマリーを生成できます。
          {:else if passkeyMeta}
            登録済み（RP ID: {passkeyMeta.rpId} / PRF:
            {passkeyMeta.prfSupported ? "対応" : "非対応"}）
          {:else}
            未登録（既定 RP ID: {effectiveRpId} で共通パスキーを登録できます）
          {/if}
        </div>
      </div>

      {#if webAuthnSupported}
        <button
          type="button"
          class="border small"
          disabled={isBusy}
          onclick={() => void handleRegisterPasskey()}
        >
          <i aria-hidden="true">passkey</i>
          <span>{passkeyMeta ? "パスキーを再登録" : "共通パスキーを登録"}</span>
        </button>
        {#if passkeyMeta}
          <button
            type="button"
            class="transparent small error-text"
            disabled={isBusy}
            onclick={handleClearPasskey}
          >
            <i aria-hidden="true">link_off</i>
            <span>登録解除</span>
          </button>
        {/if}
      {/if}
    </div>

    {#if passkeyMeta?.prfSupported && webAuthnSupported}
      <label class="switch">
        <input type="checkbox" bind:checked={includePasskeyWrap} />
        <span>生成時にパスキー（WebAuthn PRF）鍵ラップを含める</span>
      </label>
    {/if}
  </article>

  <!-- 2. リカバリパスフレーズ設定 & サマリー生成 -->
  <form
    class="bridge-form"
    onsubmit={(e) => void handleGenerateSummary(e)}
    novalidate
  >
    <div class="bold small-text">
      2. リカバリパスフレーズ設定（PBKDF2-HMAC-SHA-256 / 210,000 回反復）
    </div>
    <div class="grid no-margin">
      <div class="s12 m5">
        <div class="field label border no-margin">
          <input
            type="password"
            id="bridge-recovery-passphrase"
            autocomplete="new-password"
            bind:value={passphraseInput}
            placeholder=" "
            disabled={isBusy}
          />
          <label
            for="bridge-recovery-passphrase"
            class:active={passphraseInput.length > 0}
          >
            リカバリパスフレーズ（8 文字以上）
          </label>
        </div>
      </div>
      <div class="s12 m5">
        <div class="field label border no-margin">
          <input
            type="password"
            id="bridge-recovery-passphrase-confirm"
            autocomplete="new-password"
            bind:value={passphraseConfirmInput}
            placeholder=" "
            disabled={isBusy}
          />
          <label
            for="bridge-recovery-passphrase-confirm"
            class:active={passphraseConfirmInput.length > 0}
          >
            確認用パスフレーズ
          </label>
        </div>
      </div>
      <div class="s12 m2 row middle-align">
        <button type="submit" class="primary max" disabled={isBusy}>
          <i aria-hidden="true">encrypted</i>
          <span>{isBusy ? "生成中..." : "生成"}</span>
        </button>
      </div>
    </div>
  </form>

  <!-- 3. 生成済みサマリー出力 -->
  {#if generatedEnvelope && generatedEnvelopeJson && generatedSummaryPreview}
    <article class="border no-margin output-box">
      <div class="bold">
        生成済み E2EE サマリー（対象月: {generatedSummaryPreview.yearMonth}）
      </div>
      <div class="small-text">
        総資産 ¥{generatedSummaryPreview.totalAssetsYen.toLocaleString()} / 予算
        {generatedSummaryPreview.budgets.length} 件 / 定期支出候補
        {generatedSummaryPreview.recurringItems.length} 件 / 鍵ラップ:
        {generatedEnvelope.keyWraps.map((w) => w.kind).join(", ")}
      </div>
      <div class="row wrap no-margin output-actions">
        <button type="button" class="primary" onclick={handleDownloadSummary}>
          <i aria-hidden="true">download</i>
          <span>.mk-summary.json をダウンロード</span>
        </button>
        <button
          type="button"
          class="border"
          onclick={() => void handleCopySummary()}
        >
          <i aria-hidden="true">content_copy</i>
          <span>クリップボードへコピー</span>
        </button>
      </div>
    </article>
  {/if}
</article>

<style lang="scss">
  .settings-section {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .passkey-box {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
  }

  .passkey-meta {
    min-inline-size: 0;
  }

  .bridge-form {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  .output-box {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  .output-actions {
    gap: 0.5rem;
  }
</style>
