<script lang="ts">
  /** CSV インポート時の口座・カテゴリマッピング永続化ルール管理セクション */
  import type {
    AccountMappingAction,
    AccountMappingRule,
    CategoryMappingAction,
    CategoryMappingRule,
    ImportMappingRule,
  } from "../core/types.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";

  let statusMessage = $state<string | null>(null);

  const accountRules = $derived(
    ledgerState.importMappingRules
      .filter((r): r is AccountMappingRule => r.kind === "account")
      .slice()
      .sort((a, b) => a.sourceKey.localeCompare(b.sourceKey)),
  );

  const categoryRules = $derived(
    ledgerState.importMappingRules
      .filter((r): r is CategoryMappingRule => r.kind === "category")
      .slice()
      .sort((a, b) => a.sourceKey.localeCompare(b.sourceKey)),
  );

  const handleAccountActionChange = async (
    rule: AccountMappingRule,
    action: AccountMappingAction,
  ) => {
    const targetId =
      action === "merge"
        ? (rule.targetId ?? ledgerState.accounts[0]?.id ?? null)
        : null;
    await ledgerState.saveImportMappingRule({
      ...rule,
      kind: "account",
      action,
      targetId,
    });
    statusMessage = `「${rule.sourceKey}」の口座マッピングを更新しました。`;
  };

  const handleAccountTargetChange = async (
    rule: AccountMappingRule,
    targetId: string,
  ) => {
    await ledgerState.saveImportMappingRule({
      ...rule,
      kind: "account",
      action: "merge",
      targetId: targetId || null,
    });
    statusMessage = `「${rule.sourceKey}」のマージ先口座を更新しました。`;
  };

  const handleCategoryActionChange = async (
    rule: CategoryMappingRule,
    action: CategoryMappingAction,
  ) => {
    const candidates = ledgerState.categories.filter(
      (c) => c.kind === (rule.categoryKind ?? "expense") && !c.archived,
    );
    const targetId =
      action === "merge" ? (rule.targetId ?? candidates[0]?.id ?? null) : null;
    await ledgerState.saveImportMappingRule({
      ...rule,
      kind: "category",
      action,
      targetId,
    });
    statusMessage = `「${rule.sourceKey}」のカテゴリマッピングを更新しました。`;
  };

  const handleCategoryTargetChange = async (
    rule: CategoryMappingRule,
    targetId: string,
  ) => {
    await ledgerState.saveImportMappingRule({
      ...rule,
      kind: "category",
      action: "merge",
      targetId: targetId || null,
    });
    statusMessage = `「${rule.sourceKey}」のマージ先カテゴリを更新しました。`;
  };

  const handleCategoryCustomNameChange = async (
    rule: CategoryMappingRule,
    customCategoryName: string,
  ) => {
    await ledgerState.saveImportMappingRule({
      ...rule,
      kind: "category",
      action: "custom_name",
      customCategoryName,
      targetId: null,
    });
    statusMessage = `「${rule.sourceKey}」の指定カテゴリ名を更新しました。`;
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
    MoneyForward CSV の保有金融機関・大項目 ＞
    中項目ごとに記憶された割り当てルールです。2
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
        <div class="border rule-list" role="list">
          {#each accountRules as rule (rule.id)}
            <div class="rule-row" role="listitem">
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
                  class="transparent circle small rule-delete-btn"
                  aria-label={`${rule.sourceKey} のルールを削除`}
                  onclick={() => void handleDeleteRule(rule)}
                >
                  <i aria-hidden="true">delete</i>
                </button>
              </div>
            </div>
          {/each}
        </div>
      </div>
    {/if}

    {#if categoryRules.length > 0}
      <div class="rule-group">
        <div class="bold small-text">
          カテゴリマッピング（{categoryRules.length} 件）
        </div>
        <div class="border rule-list" role="list">
          {#each categoryRules as rule (rule.id)}
            {@const kind = rule.categoryKind ?? "expense"}
            {@const orderedCandidates =
              ledgerState.getOrderedCategoriesByKind(kind)}
            <div class="rule-row" role="listitem">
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
                    value={rule.action}
                    onchange={(e) =>
                      void handleCategoryActionChange(
                        rule,
                        e.currentTarget.value as CategoryMappingAction,
                      )}
                  >
                    <option
                      value="merge"
                      disabled={orderedCandidates.length === 0}
                    >
                      既存カテゴリへ割り当て
                    </option>
                    <option value="custom_name">
                      文字列でカテゴリ名を指定
                    </option>
                    <option value="uncategorized">未分類として取り込む</option>
                  </select>
                  <i aria-hidden="true">arrow_drop_down</i>
                </div>

                {#if rule.action === "merge"}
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
                      {#each orderedCandidates as item (item.category.id)}
                        <option value={item.category.id}>
                          {item.depth === 1 ? `　└ ${item.label}` : item.label}
                        </option>
                      {/each}
                    </select>
                    <i aria-hidden="true">arrow_drop_down</i>
                  </div>
                {:else if rule.action === "custom_name"}
                  <div class="field border small no-margin">
                    <input
                      type="text"
                      aria-label={`${rule.sourceKey} の指定カテゴリ名`}
                      value={rule.customCategoryName ?? rule.sourceKey}
                      onchange={(e) =>
                        void handleCategoryCustomNameChange(
                          rule,
                          e.currentTarget.value,
                        )}
                    />
                  </div>
                {/if}

                <button
                  type="button"
                  class="transparent circle small rule-delete-btn"
                  aria-label={`${rule.sourceKey} のルールを削除`}
                  onclick={() => void handleDeleteRule(rule)}
                >
                  <i aria-hidden="true">delete</i>
                </button>
              </div>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  {/if}
</article>

<style>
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
    max-block-size: 22rem;
    overflow-y: auto;
    border-radius: 0.75rem;
    background-color: var(--surface);
  }

  .rule-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.6rem;
    padding: 0.65rem 0.75rem;
    block-size: auto;
    min-block-size: 0;
    border-bottom: 1px solid var(--outline-variant);
  }

  .rule-row:last-child {
    border-bottom: none;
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
    gap: 0.5rem;
    flex: 1 1 16rem;
    justify-content: flex-end;
    min-inline-size: 0;
  }

  .rule-controls .field {
    min-inline-size: 0;
    flex: 1 1 9.5rem;
  }

  @media (max-width: 600px) {
    .rule-row {
      flex-direction: column;
      align-items: stretch;
    }

    .rule-source {
      flex: 0 0 auto;
      inline-size: 100%;
    }

    .rule-controls {
      flex: 0 0 auto;
      flex-direction: column;
      align-items: stretch;
      inline-size: 100%;
    }

    .rule-controls .field {
      flex: 0 0 auto;
      inline-size: 100%;
    }

    .rule-delete-btn {
      align-self: flex-end;
    }
  }

  .chip.tiny {
    block-size: 1.25rem;
    padding: 0 0.4rem;
    font-size: 0.7rem;
    margin-inline-start: 0.25rem;
  }
</style>
