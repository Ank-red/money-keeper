<script lang="ts">
  import { Icon } from "aquarim/svelte";
  import { onMount } from "svelte";
  import {
    MAX_IMPORT_FILE_BYTES,
    validateImportFileSize,
  } from "../core/backup.ts";
  import type { ConnectorResult } from "../core/connectorContract.ts";
  import type { OctopusEnergyDataset } from "../core/connectorOctopusEnergy.ts";
  import {
    fetchOctopusEnergyDataset,
    loadOctopusLocalConfig,
    octopusEnergyConnector,
    parseOctopusJsonFallback,
    saveOctopusLocalConfig,
  } from "../core/connectorOctopusEnergy.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";

  interface Props {
    defaultAccountId?: string;
  }

  let { defaultAccountId = "" }: Props = $props();

  let accountNumber = $state("");
  let authMode = $state<"email" | "apikey">("email");
  let email = $state("");
  let password = $state("");
  let apiKey = $state("");
  let unitPrice = $state(31);
  let includeDailyEstimates = $state(false);

  let isBusy = $state(false);
  let errorMessage = $state<string | null>(null);
  let statusMessage = $state<string | null>(null);
  let dataset = $state<OctopusEnergyDataset | null>(null);
  let connectorResult = $state<ConnectorResult | null>(null);
  let selectedEventIds = $state<Set<string>>(new Set());

  onMount(() => {
    const saved = loadOctopusLocalConfig();
    if (saved) {
      accountNumber = saved.accountNumber;
      email = saved.email ?? "";
      unitPrice = saved.unitPriceYenPerKwh;
    }
  });

  const maxDailyKwh = $derived(
    dataset && dataset.dailyUsages.length > 0
      ? Math.max(...dataset.dailyUsages.map((d) => d.totalKwh), 1)
      : 1,
  );

  const totalKwh = $derived(
    dataset
      ? Math.round(
          dataset.dailyUsages.reduce((sum, d) => sum + d.totalKwh, 0) * 100,
        ) / 100
      : 0,
  );

  const rebuildConnectorResult = async (nextDataset: OctopusEnergyDataset) => {
    const res = await octopusEnergyConnector.parse(nextDataset, {
      accountId: defaultAccountId || undefined,
      includeDailyEstimates:
        includeDailyEstimates || nextDataset.bills.length === 0,
      unitPriceYenPerKwh: unitPrice,
    });
    connectorResult = res;
    selectedEventIds = new Set(res.events.map((ev) => ev.id));
  };

  const handleFetchFromApi = async () => {
    errorMessage = null;
    statusMessage = null;
    isBusy = true;
    try {
      saveOctopusLocalConfig({
        accountNumber: accountNumber.trim(),
        email: email.trim(),
        unitPriceYenPerKwh: unitPrice,
      });
      const fetched = await fetchOctopusEnergyDataset({
        accountNumber,
        email: authMode === "email" ? email : undefined,
        password: authMode === "email" ? password : undefined,
        apiKey: authMode === "apikey" ? apiKey : undefined,
        unitPriceYenPerKwh: unitPrice,
      });
      dataset = fetched;
      await rebuildConnectorResult(fetched);
      statusMessage = `オクトパスエナジーから日次使用量 ${fetched.dailyUsages.length} 日分・請求 ${fetched.bills.length} 件を取得しました。`;
    } catch (err) {
      errorMessage =
        err instanceof Error
          ? err.message
          : "オクトパスエナジー API からの取得に失敗しました。";
    } finally {
      isBusy = false;
    }
  };

  const handleJsonFile = async (event: Event) => {
    errorMessage = null;
    statusMessage = null;
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) {
      return;
    }
    const sizeErr = validateImportFileSize(file.size, MAX_IMPORT_FILE_BYTES);
    if (sizeErr) {
      errorMessage = sizeErr;
      input.value = "";
      return;
    }
    try {
      const text = await file.text();
      const parsed = parseOctopusJsonFallback(text, unitPrice);
      dataset = parsed;
      await rebuildConnectorResult(parsed);
      statusMessage = `ローカル JSON「${file.name}」を読み込みました（日次 ${parsed.dailyUsages.length} 日分 / 請求 ${parsed.bills.length} 件）。`;
    } catch (err) {
      errorMessage =
        err instanceof Error
          ? err.message
          : "JSON ファイルの読み込みに失敗しました。";
    } finally {
      input.value = "";
    }
  };

  const handleCommit = async () => {
    if (!connectorResult || selectedEventIds.size === 0 || isBusy) {
      return;
    }
    isBusy = true;
    errorMessage = null;
    try {
      const summary = await ledgerState.commitConnectorResult(connectorResult, {
        defaultAccountId: defaultAccountId || undefined,
        autoCreateMissing: true,
        selectedEventIds,
      });
      statusMessage = `電気代データを取り込みました（新規取引 ${summary.createdTransactionCount} 件 / 重複スキップ ${summary.duplicateSkippedCount} 件）。`;
      connectorResult = null;
      selectedEventIds = new Set();
    } catch (err) {
      errorMessage =
        err instanceof Error ? err.message : "取り込みの保存に失敗しました。";
    } finally {
      isBusy = false;
    }
  };
</script>

<article class="no-margin border octopus-panel">
  <h5>オクトパスエナジー連携（電力使用量・電気代）</h5>
  <div class="octopus-intro small-text">
    <div class="bold">連携するとできること</div>
    <ul class="octopus-feature-list">
      <li>直近 30 日間の日別電力使用量グラフと概算電気代を確認できます。</li>
      <li>
        確定請求または日次概算を、電気代の支出明細としてタイムラインへ取り込めます。
      </li>
    </ul>
    <p class="no-margin">
      認証情報は端末内のみで扱い、中継プロキシ（<code>/api/proxy/octopus</code
      >）は公式エンドポイントへの CORS
      パススルーのみを行い、トークンや応答内容を一切保存・ログ出力しません。
    </p>
  </div>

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

  {#if dataset?.warnings && dataset.warnings.length > 0}
    <article class="tertiary-container no-margin">
      {#each dataset.warnings as warn, idx (idx)}
        <p class="small-text no-margin">⚠ {warn}</p>
      {/each}
    </article>
  {/if}

  <div class="grid">
    <div class="s12 m6">
      <div class="field label border no-margin">
        <input
          type="text"
          id="octopus-account-number"
          bind:value={accountNumber}
          placeholder=" "
        />
        <label
          for="octopus-account-number"
          class:active={accountNumber.length > 0}
        >
          アカウント番号（例: A-XXXXXXXX）
        </label>
      </div>
    </div>

    <div class="s12 m3">
      <div class="field label suffix border no-margin">
        <select id="octopus-auth-mode" bind:value={authMode}>
          <option value="email">メール＋パスワード</option>
          <option value="apikey">Kraken API キー</option>
        </select>
        <label for="octopus-auth-mode" class="active">認証方式</label>
        <Icon name="arrow_drop_down" />
      </div>
    </div>

    <div class="s12 m3">
      <div class="field label border no-margin">
        <input
          type="number"
          id="octopus-unit-price"
          min="1"
          step="1"
          bind:value={unitPrice}
        />
        <label for="octopus-unit-price" class="active">概算単価（円/kWh）</label
        >
      </div>
    </div>

    {#if authMode === "email"}
      <div class="s12 m6">
        <div class="field label border no-margin">
          <input
            type="email"
            id="octopus-email"
            autocomplete="username"
            bind:value={email}
            placeholder=" "
          />
          <label for="octopus-email" class:active={email.length > 0}>
            登録メールアドレス
          </label>
        </div>
      </div>
      <div class="s12 m6">
        <div class="field label border no-margin">
          <input
            type="password"
            id="octopus-password"
            autocomplete="current-password"
            bind:value={password}
            placeholder=" "
          />
          <label for="octopus-password" class:active={password.length > 0}>
            パスワード（端末未保存・実行時のみ使用）
          </label>
        </div>
      </div>
    {:else}
      <div class="s12">
        <div class="field label border no-margin">
          <input
            type="password"
            id="octopus-apikey"
            bind:value={apiKey}
            placeholder=" "
          />
          <label for="octopus-apikey" class:active={apiKey.length > 0}>
            Kraken API キー（端末未保存・実行時のみ使用）
          </label>
        </div>
      </div>
    {/if}
  </div>

  <div class="daily-option-box">
    <label class="switch">
      <input
        type="checkbox"
        bind:checked={includeDailyEstimates}
        onchange={() => {
          if (dataset) {
            void rebuildConnectorResult(dataset);
          }
        }}
      />
      <span>確定請求に加えて日次概算も取り込み候補に含める</span>
    </label>
    <p class="small-text no-margin daily-option-note">
      ※ 日次概算スイッチは毎日の電気代を日割りで記録したい場合のみ ON
      にしてください（銀行引落や CSV
      の月次電気代と併用すると二重計上になります）。
    </p>
  </div>

  <div class="row wrap action-row">
    <div class="max"></div>
    <label class="button border">
      <Icon name="data_object" />
      <span>検証用 JSON を読み込む</span>
      <input
        type="file"
        accept="application/json,.json"
        class="hidden-input"
        onchange={(e) => void handleJsonFile(e)}
      />
    </label>
    <button
      type="button"
      class="primary"
      disabled={isBusy}
      onclick={() => void handleFetchFromApi()}
    >
      <Icon name="bolt" />
      <span>{isBusy ? "取得中..." : "API から電力データを取得"}</span>
    </button>
  </div>

  {#if dataset && dataset.dailyUsages.length > 0}
    <div class="usage-chart-box">
      <div class="row wrap">
        <span class="bold">日次電力使用量の推移</span>
        <span class="chip small fill">合計 {totalKwh.toFixed(2)} kWh</span>
        <span class="chip small">
          対象 {dataset.dailyUsages.length} 日分
        </span>
      </div>
      <div class="usage-bars">
        {#each dataset.dailyUsages.slice(-14) as day (day.date)}
          <div class="usage-bar-row">
            <span class="usage-date small-text">{day.date.slice(5)}</span>
            <div class="usage-track">
              <div
                class="usage-fill"
                style:width={`${Math.max(4, Math.round((day.totalKwh / maxDailyKwh) * 100))}%`}
              ></div>
            </div>
            <span class="usage-val small-text">
              {day.totalKwh.toFixed(1)} kWh（約¥{day.estimatedYen.toLocaleString()}）
            </span>
          </div>
        {/each}
      </div>
    </div>
  {/if}

  {#if connectorResult && connectorResult.events.length > 0}
    <div class="preview-box">
      <div class="bold">取り込み候補（{connectorResult.events.length} 件）</div>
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
            <span class="bold error-text">
              -¥{Math.abs(ev.amount).toLocaleString()}
            </span>
          </li>
        {/each}
      </ul>
      <nav class="right-align">
        <button
          type="button"
          class="primary"
          disabled={selectedEventIds.size === 0 || isBusy}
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
  .octopus-panel {
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
  }

  .octopus-intro {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    padding: 0.7rem 0.9rem;
    background-color: var(--surface-container-low);
    border-radius: 0.75rem;
  }

  .octopus-feature-list {
    margin: 0;
    padding-inline-start: 1.25rem;
  }

  .daily-option-box {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .daily-option-note {
    opacity: 0.82;
  }

  .action-row {
    align-items: center;
    gap: 0.6rem;
  }

  .hidden-input {
    display: none;
  }

  .usage-chart-box {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    padding: 0.75rem 1rem;
    background-color: var(--surface-container-low);
    border-radius: 0.75rem;
  }

  .usage-bars {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .usage-bar-row {
    display: grid;
    grid-template-columns: 3.5rem 1fr auto;
    align-items: center;
    gap: 0.5rem;
  }

  .usage-track {
    block-size: 0.55rem;
    overflow: hidden;
    background-color: var(--surface-variant);
    border-radius: 999px;
  }

  .usage-fill {
    block-size: 100%;
    background-color: var(--primary);
    border-radius: 999px;
  }

  .usage-val {
    white-space: nowrap;
  }

  .preview-box {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
  }
</style>
