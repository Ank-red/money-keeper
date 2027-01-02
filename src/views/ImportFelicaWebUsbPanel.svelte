<script lang="ts">
  import { Icon } from "aquarim/svelte";
  import { onMount } from "svelte";
  import type { ConnectorResult } from "../core/connectorContract.ts";
  import type { FelicaReadSnapshot } from "../core/connectorFelicaWebUsb.ts";
  import {
    felicaWebUsbConnector,
    isFelicaWebUsbSupported,
    parseFelicaHexDump,
    readFelicaViaWebUsb,
  } from "../core/connectorFelicaWebUsb.ts";
  import type { FelicaCardType } from "../core/importerTypes.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";

  interface Props {
    defaultAccountId?: string;
  }

  let { defaultAccountId = "" }: Props = $props();

  let webUsbSupported = $state(false);
  let cardType = $state<FelicaCardType>("icoca");
  let hexDumpInput = $state("");
  let isReading = $state(false);
  let errorMessage = $state<string | null>(null);
  let statusMessage = $state<string | null>(null);
  let snapshot = $state<FelicaReadSnapshot | null>(null);
  let connectorResult = $state<ConnectorResult | null>(null);
  let selectedEventIds = $state<Set<string>>(new Set());

  onMount(() => {
    webUsbSupported = isFelicaWebUsbSupported();
  });

  const applySnapshot = async (next: FelicaReadSnapshot) => {
    snapshot = next;
    const res = await felicaWebUsbConnector.parse(next, {
      accountId: defaultAccountId || undefined,
      cardType,
    });
    connectorResult = res;
    selectedEventIds = new Set(res.events.map((ev) => ev.id));
  };

  const handleReadWebUsb = async () => {
    errorMessage = null;
    statusMessage = null;
    isReading = true;
    try {
      const read = await readFelicaViaWebUsb(cardType);
      await applySnapshot(read);
      statusMessage = `${read.deviceName ?? "リーダー"} から ${read.records.length} 件の履歴ブロックを読み取りました（現在残高: ${read.latestBalance !== null ? `¥${read.latestBalance.toLocaleString()}` : "不明"}）。`;
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotFoundError") {
        return;
      }
      errorMessage =
        err instanceof Error
          ? err.message
          : "FeliCa カードの読み取りに失敗しました。";
    } finally {
      isReading = false;
    }
  };

  const handleParseHexDump = async () => {
    errorMessage = null;
    statusMessage = null;
    if (!hexDumpInput.trim()) {
      errorMessage = "16 バイト（32 桁 HEX）の履歴ダンプを入力してください。";
      return;
    }
    try {
      const parsed = parseFelicaHexDump(hexDumpInput, "local-dump", cardType);
      await applySnapshot(parsed);
      statusMessage = `HEX ダンプから ${parsed.records.length} 件の履歴ブロックを解析しました。`;
    } catch (err) {
      errorMessage =
        err instanceof Error ? err.message : "HEX ダンプの解析に失敗しました。";
    }
  };

  const handleCommit = async () => {
    if (!connectorResult || selectedEventIds.size === 0 || isReading) {
      return;
    }
    isReading = true;
    errorMessage = null;
    try {
      const summary = await ledgerState.commitConnectorResult(connectorResult, {
        defaultAccountId: defaultAccountId || undefined,
        autoCreateMissing: false,
        selectedEventIds,
      });
      statusMessage = `交通系 IC 履歴を取り込みました（新規取引 ${summary.createdTransactionCount} 件 / 重複スキップ ${summary.duplicateSkippedCount} 件）。`;
      connectorResult = null;
      selectedEventIds = new Set();
    } catch (err) {
      errorMessage =
        err instanceof Error ? err.message : "取り込みの保存に失敗しました。";
    } finally {
      isReading = false;
    }
  };
</script>

<article class="no-margin border felica-panel">
  <div class="row wrap">
    <h5 class="max no-margin">交通系 IC (FeliCa / WebUSB) 読み取り</h5>
    <span class="chip small fill">実験的コネクター</span>
  </div>
  <p class="small-text">
    PC に接続した Sony PaSoRi RC-S380 等の非接触 IC カードリーダーから、交通系
    IC カード（ICOCA・Suica・PASMO
    等）の平文履歴ブロックを読み取り、残高差分を自動で取り込みます。 カード固有
    ID は端末内でハッシュ化し、生 IDm は保存しません。
  </p>

  {#if errorMessage}
    <article class="error-container no-margin" role="alert">
      <p>{errorMessage}</p>
    </article>
  {/if}

  {#if statusMessage}
    <article class="secondary-container no-margin">
      <p class="no-margin">{statusMessage}</p>
    </article>
  {/if}

  <div class="grid">
    <div class="s12 m6">
      <div class="field label suffix border no-margin">
        <select id="felica-card-type" bind:value={cardType}>
          <option value="icoca">ICOCA</option>
          <option value="suica">Suica</option>
          <option value="pasmo">PASMO</option>
          <option value="pitapa">PiTaPa</option>
          <option value="nimoca">nimoca</option>
          <option value="hayakaken">はやかけん</option>
          <option value="kitaca">Kitaca</option>
          <option value="manaca">manaca</option>
          <option value="sugoca">SUGOCA</option>
          <option value="toica">TOICA</option>
          <option value="other">その他交通系 IC</option>
        </select>
        <label for="felica-card-type" class="active">カード種別</label>
        <Icon name="arrow_drop_down" />
      </div>
    </div>

    <div class="s12 m6 row middle-align">
      {#if webUsbSupported}
        <button
          type="button"
          class="primary max"
          disabled={isReading}
          onclick={() => void handleReadWebUsb()}
        >
          <Icon name="nfc" />
          <span>
            {isReading
              ? "カード読み取り中..."
              : "WebUSB リーダーから履歴を読み取る"}
          </span>
        </button>
      {:else}
        <div class="small-text unsupported-note">
          お使いのブラウザは WebUSB 非対応です（PC 版 Chrome / Edge
          で利用できます）。 モバイル ICOCA 等は「レシート / スクショ
          OCR」タブから取り込めます。
        </div>
      {/if}
    </div>
  </div>

  <details class="hex-dump-box">
    <summary class="small-text bold">
      ローカル検証用：16 バイト履歴 HEX ダンプから解析する
    </summary>
    <div class="field textarea label border">
      <textarea
        id="felica-hex-input"
        rows="4"
        bind:value={hexDumpInput}
        placeholder=" "></textarea>
      <label for="felica-hex-input" class:active={hexDumpInput.length > 0}>
        32 桁 HEX（16 バイト）を新しい順に改行区切りで貼り付け
      </label>
    </div>
    <nav class="right-align no-margin">
      <button
        type="button"
        class="border"
        disabled={isReading}
        onclick={() => void handleParseHexDump()}
      >
        <Icon name="memory" />
        <span>HEX ダンプを解析</span>
      </button>
    </nav>
  </details>

  {#if snapshot && snapshot.latestBalance !== null}
    <div class="row wrap balance-banner">
      <span class="chip small fill">
        カード残高: ¥{snapshot.latestBalance.toLocaleString()}
      </span>
      <span class="chip small">
        読取履歴: {snapshot.records.length} 件
      </span>
    </div>
  {/if}

  {#if connectorResult && connectorResult.events.length > 0}
    <div class="preview-box">
      <ul class="list border">
        {#each connectorResult.events as ev (ev.id)}
          <li class="row">
            <label class="checkbox">
              <input
                type="checkbox"
                checked={selectedEventIds.has(ev.id)}
                onchange={() => {
                  const next = new Set(selectedEventIds);
                  if (next.has(ev.id)) {
                    next.delete(ev.id);
                  } else {
                    next.add(ev.id);
                  }
                  selectedEventIds = next;
                }}
              />
              <span></span>
            </label>
            <div class="max">
              <div class="bold">{ev.occurredDate} ・ {ev.payee}</div>
              <div class="small-text">{ev.description}</div>
            </div>
            <span
              class="bold"
              class:error-text={ev.amount < 0}
              class:primary-text={ev.amount >= 0}
            >
              {ev.amount >= 0 ? "+" : "-"}¥{Math.abs(
                ev.amount,
              ).toLocaleString()}
            </span>
          </li>
        {/each}
      </ul>
      <nav class="right-align">
        <button
          type="button"
          class="primary"
          disabled={selectedEventIds.size === 0 || isReading}
          onclick={() => void handleCommit()}
        >
          <Icon name="download_done" />
          <span>選択した {selectedEventIds.size} 件を取り込む</span>
        </button>
      </nav>
    </div>
  {/if}
</article>

<style>
  .felica-panel {
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
  }

  .unsupported-note {
    padding: 0.6rem 0.75rem;
    background-color: var(--surface-container-low);
    border-radius: 0.5rem;
  }

  .hex-dump-box {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
    padding: 0.75rem 1rem;
    background-color: var(--surface-container-low);
    border-radius: 0.75rem;
  }

  .balance-banner {
    gap: 0.45rem;
  }

  .preview-box {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
  }
</style>
