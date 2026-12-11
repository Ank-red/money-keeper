<script lang="ts">
  import type {
    AccountMappingAction,
    CategoryMappingAction,
    ImportMappingRule,
  } from "../../core/types";
  import { ledgerState } from "../../states/ledgerState.svelte";

  let statusMessage = $state<string | null>(null);

  const accountRules = $derived(
    ledgerState.importMappingRules
      .filter((r) => r.kind === "account")
      .slice()
      .sort((a, b) => a.sourceKey.localeCompare(b.sourceKey)),
  );

  const categoryRules = $derived(
    ledgerState.importMappingRules
      .filter((r) => r.kind === "category")
      .slice()
      .sort((a, b) => a.sourceKey.localeCompare(b.sourceKey)),
  );

  const handleAccountActionChange = async (
    rule: ImportMappingRule,
    action: AccountMappingAction,
  ) => {
    const targetId =
      action === "merge"
        ? (rule.targetId ?? ledgerState.accounts[0]?.id ?? null)
        : null;
    await ledgerState.saveImportMappingRule({
      ...rule,
      action,
      targetId,
    });
    statusMessage = `「${rule.sourceKey}」の口座マッピングを更新しました。`;
  };

  const handleAccountTargetChange = async (
    rule: ImportMappingRule,
    targetId: string,
  ) => {
    await ledgerState.saveImportMappingRule({
      ...rule,
      action: "merge",
      targetId: targetId || null,
    });
    statusMessage = `「${rule.sourceKey}」のマージ先口座を更新しました。`;
  };

  const handleCategoryActionChange = async (
    rule: ImportMappingRule,
    action: CategoryMappingAction,
  ) => {
    const candidates = ledgerState.categories.filter(
      (c) => c.kind === (rule.categoryKind ?? "expense") && !c.archived,
    );
    const targetId =
      action === "merge" ? (rule.targetId ?? candidates[0]?.id ?? null) : null;
    await ledgerState.saveImportMappingRule({
      ...rule,
      action,
      targetId,
    });
    statusMessage = `「${rule.sourceKey}」のカテゴリマッピングを更新しました。`;
  };

  const handleCategoryTargetChange = async (
    rule: ImportMappingRule,
    targetId: string,
  ) => {
    await ledgerState.saveImportMappingRule({
      ...rule,
      action: "merge",
      targetId: targetId || null,
    });
    statusMessage = `「${rule.sourceKey}」のマージ先カテゴリを更新しました。`;
  };

  const handleDeleteRule = async (rule: ImportMappingRule) => {
    await ledgerState.deleteImportMappingRule(rule.id);
    statusMessage = `「${rule.sourceKey}」のマッピングルールを削除しました（次回 CSV 読込時に再確認されます）。`;
  };
</script>

<article class="no-margin mapping-settings-section">
  <h5>CSV インポートマッピングルール</h5>
  <hr class="medium" />
  <p class="small-text no-margin">
    MoneyForward CSV の保有金融機関・大項目ごとに記憶された割り当てルールです。2
    回目以降の取り込みやフォルダ差分同期で自動適用されます。
  </p>

  {#if statusMessage}
    <p class="primary-text small-text no-margin">{statusMessage}</p>
  {/if}

  {#if accountRules.length === 0 && categoryRules.length === 0}
    <p class="small-text no-margin">
      保存済みのマッピングルールはまだありません。CSV
      取り込み時に決定した割り当てが自動で記憶されます。
    </p>
  {:else}
    {#if accountRules.length > 0}
      <div class="rule-group">
        <div class="bold small-text">
          口座マッピング（{accountRules.length} 件）
        </div>
        <ul class="list border rule-list">
          {#each accountRules as rule (rule.id)}
            <li class="rule-row">
              <div class="rule-source">
                <div class="bold">{rule.sourceKey}</div>
              </div>
              <div class="rule-controls">
                <div class="field border suffix small no-margin">
                  <select
                    aria-label={`${rule.sourceKey} の割り当て方式`}
                    value={rule.action === "unlinked" ? "unlinked" : "merge"}
                    onchange={(e) =>
                      void handleAccountActionChange(
                        rule,
                        e.currentTarget.value as AccountMappingAction,
                      )}
                  >
                    <option
                      value="merge"
                      disabled={ledgerState.accounts.length === 0}
                    >
                      口座へ割り当て
                    </option>
                    <option value="unlinked">
                      口座に紐付けない（口座なし）
                    </option>
                  </select>
                  <i aria-hidden="true">arrow_drop_down</i>
                </div>

                {#if rule.action !== "unlinked"}
                  <div class="field border suffix small no-margin">
                    <select
                      aria-label={`${rule.sourceKey} の割り当て先口座`}
                      value={rule.targetId ?? ""}
                      onchange={(e) =>
                        void handleAccountTargetChange(
                          rule,
                          e.currentTarget.value,
                        )}
                    >
                      {#each ledgerState.accounts as acc (acc.id)}
                        <option value={acc.id}>{acc.name}</option>
                      {/each}
                    </select>
                    <i aria-hidden="true">arrow_drop_down</i>
                  </div>
                {/if}

                <button
                  type="button"
                  class="transparent circle small"
                  aria-label={`${rule.sourceKey} のルールを削除`}
                  onclick={() => void handleDeleteRule(rule)}
                >
                  <i aria-hidden="true">delete</i>
                </button>
              </div>
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if categoryRules.length > 0}
      <div class="rule-group">
        <div class="bold small-text">
          カテゴリマッピング（{categoryRules.length} 件）
        </div>
        <ul class="list border rule-list">
          {#each categoryRules as rule (rule.id)}
            {@const kind = rule.categoryKind ?? "expense"}
            {@const candidates = ledgerState.categories.filter(
              (c) => c.kind === kind && !c.archived,
            )}
            <li class="rule-row">
              <div class="rule-source">
                <div class="bold">
                  {rule.sourceKey}
                  <span class="chip tiny">
                    {kind === "expense" ? "支出" : "収入"}
                  </span>
                </div>
              </div>
              <div class="rule-controls">
                <div class="field border suffix small no-margin">
                  <select
                    aria-label={`${rule.sourceKey} の割り当て方式`}
                    value={rule.action === "uncategorized"
                      ? "uncategorized"
                      : "merge"}
                    onchange={(e) =>
                      void handleCategoryActionChange(
                        rule,
                        e.currentTarget.value as CategoryMappingAction,
                      )}
                  >
                    <option value="merge" disabled={candidates.length === 0}>
                      カテゴリへ割り当て
                    </option>
                    <option value="uncategorized">未分類として取り込む</option>
                  </select>
                  <i aria-hidden="true">arrow_drop_down</i>
                </div>

                {#if rule.action !== "uncategorized"}
                  <div class="field border suffix small no-margin">
                    <select
                      aria-label={`${rule.sourceKey} の割り当て先カテゴリ`}
                      value={rule.targetId ?? ""}
                      onchange={(e) =>
                        void handleCategoryTargetChange(
                          rule,
                          e.currentTarget.value,
                        )}
                    >
                      {#each candidates as cat (cat.id)}
                        <option value={cat.id}>{cat.name}</option>
                      {/each}
                    </select>
                    <i aria-hidden="true">arrow_drop_down</i>
                  </div>
                {/if}

                <button
                  type="button"
                  class="transparent circle small"
                  aria-label={`${rule.sourceKey} のルールを削除`}
                  onclick={() => void handleDeleteRule(rule)}
                >
                  <i aria-hidden="true">delete</i>
                </button>
              </div>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
  {/if}
</article>

<style lang="scss">
  .mapping-settings-section {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .rule-group {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .rule-list {
    max-block-size: 20rem;
    overflow-y: auto;
  }

  .rule-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.5rem 0.75rem;
  }

  .rule-source {
    flex: 1 1 10rem;
    min-inline-size: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .rule-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
    flex: 1 1 16rem;
    justify-content: flex-end;
  }

  .rule-controls .field {
    min-inline-size: 9.5rem;
    flex: 1 1 9.5rem;
  }

  .chip.tiny {
    block-size: 1.25rem;
    padding: 0 0.4rem;
    font-size: 0.7rem;
    margin-inline-start: 0.25rem;
  }
</style>
