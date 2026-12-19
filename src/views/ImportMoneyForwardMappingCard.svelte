<script lang="ts">
  /** MoneyForward CSV 取り込み時の口座・カテゴリマッピング確認・編集カード */
  import type {
    AccountMappingDraft,
    CategoryMappingDraft,
  } from "../core/importMapping.ts";
  import type {
    AccountMappingAction,
    CategoryMappingAction,
  } from "../core/types.ts";
  import { ledgerState } from "../states/ledgerState.svelte.ts";

  interface Props {
    accountDrafts: AccountMappingDraft[];
    categoryDrafts: CategoryMappingDraft[];
    createAccountCount: number;
    unlinkedAccountCount: number;
    createCategoryCount: number;
    unknownAccountCount: number;
    unknownCategoryCount: number;
    showMappingEditor: boolean;
    onUpdateAccountAction: (idx: number, action: AccountMappingAction) => void;
    onUpdateAccountCategory: (idx: number, accountCategoryId: string) => void;
    onUpdateAccountTarget: (idx: number, targetId: string) => void;
    onUpdateCategoryAction: (
      idx: number,
      action: CategoryMappingAction,
    ) => void;
    onUpdateCategoryTarget: (idx: number, targetId: string) => void;
    onUpdateCategoryCustomName: (idx: number, name: string) => void;
  }

  let {
    accountDrafts,
    categoryDrafts,
    createAccountCount,
    unlinkedAccountCount,
    createCategoryCount,
    unknownAccountCount,
    unknownCategoryCount,
    showMappingEditor = $bindable(),
    onUpdateAccountAction,
    onUpdateAccountCategory,
    onUpdateAccountTarget,
    onUpdateCategoryAction,
    onUpdateCategoryTarget,
    onUpdateCategoryCustomName,
  }: Props = $props();
</script>

<div class="mapping-card">
  <div class="row wrap mapping-header">
    <div class="max">
      <div class="bold">口座・カテゴリマッピング（設定は自動記憶されます）</div>
      <div class="small-text">
        口座 {accountDrafts.length} 件（新規 {createAccountCount}・口座なし
        {unlinkedAccountCount}） ／ カテゴリ {categoryDrafts.length} 件（新規
        {createCategoryCount}）
        {#if unknownAccountCount + unknownCategoryCount > 0}
          ・<strong
            >未登録 {unknownAccountCount + unknownCategoryCount} 件</strong
          >
        {:else}
          ・すべて保存済みルールで解決済み
        {/if}
      </div>
    </div>
    <button
      type="button"
      class="border small"
      onclick={() => (showMappingEditor = !showMappingEditor)}
    >
      <i aria-hidden="true">
        {showMappingEditor ? "expand_less" : "tune"}
      </i>
      <span>
        {showMappingEditor ? "マッピングを閉じる" : "割り当てを見直す"}
      </span>
    </button>
  </div>

  {#if showMappingEditor}
    {#if accountDrafts.length > 0}
      <div class="mapping-group">
        <div class="bold small-text">
          保有金融機関の割り当て（{accountDrafts.length} 件）
        </div>
        <div class="border mapping-list" role="list">
          {#each accountDrafts as draft, idx (`acc:${draft.sourceKey}`)}
            <div class="mapping-row" role="listitem">
              <div class="mapping-source">
                <div class="bold">{draft.sourceKey}</div>
                <div class="small-text">
                  {draft.count} 件
                  {#if !draft.isKnownRule}
                    <span class="chip tiny primary">新規</span>
                  {:else}
                    <span class="chip tiny">記憶済み</span>
                  {/if}
                </div>
              </div>
              <div class="mapping-controls">
                <div class="field border suffix small no-margin">
                  <select
                    aria-label={`${draft.sourceKey} の割り当て方法`}
                    value={draft.action}
                    onchange={(e) =>
                      onUpdateAccountAction(
                        idx,
                        e.currentTarget.value as AccountMappingAction,
                      )}
                  >
                    <option value="create">新規口座として作成</option>
                    <option
                      value="merge"
                      disabled={ledgerState.accounts.length === 0}
                    >
                      既存口座へマージ
                    </option>
                    <option value="unlinked">
                      口座に紐付けない（口座なし）
                    </option>
                  </select>
                  <i aria-hidden="true">arrow_drop_down</i>
                </div>

                {#if draft.action === "create"}
                  <div class="field border suffix small no-margin">
                    <select
                      aria-label={`${draft.sourceKey} の口座カテゴリ`}
                      value={draft.accountCategoryId}
                      onchange={(e) =>
                        onUpdateAccountCategory(idx, e.currentTarget.value)}
                    >
                      {#each ledgerState.sortedAccountCategories as accCat (accCat.id)}
                        <option value={accCat.id}>{accCat.name}</option>
                      {/each}
                    </select>
                    <i aria-hidden="true">arrow_drop_down</i>
                  </div>
                {:else if draft.action === "merge"}
                  <div class="field border suffix small no-margin">
                    <select
                      aria-label={`${draft.sourceKey} のマージ先口座`}
                      value={draft.targetId ?? ""}
                      onchange={(e) =>
                        onUpdateAccountTarget(idx, e.currentTarget.value)}
                    >
                      {#each ledgerState.accounts as acc (acc.id)}
                        <option value={acc.id}>{acc.name}</option>
                      {/each}
                    </select>
                    <i aria-hidden="true">arrow_drop_down</i>
                  </div>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      </div>
    {/if}

    {#if categoryDrafts.length > 0}
      <div class="mapping-group">
        <div class="bold small-text">
          大項目 ＞ 中項目の割り当て（{categoryDrafts.length} 件）
        </div>
        <div class="border mapping-list" role="list">
          {#each categoryDrafts as draft, idx (`cat:${draft.categoryKind}:${draft.sourceKey}`)}
            {@const mergeCandidates = ledgerState.getOrderedCategoriesByKind(
              draft.categoryKind,
            )}
            <div class="mapping-row" role="listitem">
              <div class="mapping-source">
                <div class="bold">
                  {draft.sourceKey}
                  <span class="chip tiny">
                    {draft.categoryKind === "expense" ? "支出" : "収入"}
                  </span>
                </div>
                <div class="small-text">
                  {draft.count} 件
                  {#if !draft.isKnownRule}
                    <span class="chip tiny primary">新規</span>
                  {:else}
                    <span class="chip tiny">記憶済み</span>
                  {/if}
                </div>
              </div>
              <div class="mapping-controls">
                <div class="field border suffix small no-margin">
                  <select
                    aria-label={`${draft.sourceKey} の割り当て方法`}
                    value={draft.action}
                    onchange={(e) =>
                      onUpdateCategoryAction(
                        idx,
                        e.currentTarget.value as CategoryMappingAction,
                      )}
                  >
                    <option value="custom_name">
                      文字列でカテゴリ名を指定（同名自動合流）
                    </option>
                    <option
                      value="merge"
                      disabled={mergeCandidates.length === 0}
                    >
                      既存カテゴリを選択
                    </option>
                    <option value="uncategorized">
                      未分類として取り込む
                    </option>
                  </select>
                  <i aria-hidden="true">arrow_drop_down</i>
                </div>

                {#if draft.action === "merge"}
                  <div class="field border suffix small no-margin">
                    <select
                      aria-label={`${draft.sourceKey} のマージ先カテゴリ`}
                      value={draft.targetId ?? ""}
                      onchange={(e) =>
                        onUpdateCategoryTarget(idx, e.currentTarget.value)}
                    >
                      {#each mergeCandidates as item (item.category.id)}
                        <option value={item.category.id}>
                          {item.depth === 1 ? `　└ ${item.label}` : item.label}
                        </option>
                      {/each}
                    </select>
                    <i aria-hidden="true">arrow_drop_down</i>
                  </div>
                {:else if draft.action === "custom_name"}
                  <div class="field border small no-margin">
                    <input
                      type="text"
                      aria-label={`${draft.sourceKey} の指定カテゴリ名`}
                      placeholder="例: 給与 または 食費 / 外食"
                      value={draft.customCategoryName}
                      oninput={(e) =>
                        onUpdateCategoryCustomName(idx, e.currentTarget.value)}
                    />
                  </div>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  {/if}
</div>

<style>
  .mapping-card {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding: 0.85rem;
    border: 1px solid var(--outline-variant);
    border-radius: 0.75rem;
    background: var(--surface);
  }

  .mapping-header {
    gap: 0.5rem;
    align-items: center;
  }

  .mapping-group {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }

  .mapping-list {
    border-radius: 0.65rem;
    overflow: hidden;
  }

  .mapping-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem 0.85rem;
    padding: 0.6rem 0.75rem;
    border-bottom: 1px solid var(--outline-variant);
  }

  .mapping-row:last-child {
    border-bottom: none;
  }

  .mapping-source {
    flex: 1 1 12rem;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .mapping-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }

  @media (max-width: 600px) {
    .mapping-row {
      flex-direction: column;
      align-items: stretch;
    }

    .mapping-source,
    .mapping-controls {
      flex: 0 0 auto;
      inline-size: 100%;
    }

    .mapping-controls {
      flex-direction: column;
    }
  }

  .chip.tiny {
    block-size: 1.25rem;
    padding: 0 0.45rem;
    font-size: 0.72rem;
  }
</style>
