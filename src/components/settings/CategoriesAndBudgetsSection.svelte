<script lang="ts">
  import type { Category, CategoryKind } from "../../core/types";
  import { ledgerState } from "../../states/ledgerState.svelte";

  let categoryName = $state("");
  let categoryKind = $state<CategoryKind>("expense");
  let categoryParentId = $state("");
  let categoryColor = $state("#e57373");
  let categoryIcon = $state("category");
  let categoryMessage = $state<string | null>(null);

  let editingCategoryId = $state<string | null>(null);
  let editName = $state("");
  let editParentId = $state("");
  let editColor = $state("#e57373");
  let editIcon = $state("category");

  const addParentCandidates = $derived(
    ledgerState.sortedCategories.filter(
      (cat) => !cat.archived && cat.kind === categoryKind && !cat.parentId,
    ),
  );

  const orderedAllCategories = $derived([
    ...ledgerState.getOrderedCategoriesByKind("expense", {
      includeArchived: true,
    }),
    ...ledgerState.getOrderedCategoriesByKind("income", {
      includeArchived: true,
    }),
  ]);

  const startEditCategory = (category: Category) => {
    editingCategoryId = category.id;
    editName = category.name;
    editParentId = category.parentId ?? "";
    editColor = category.color;
    editIcon = category.icon;
  };

  const handleSaveEditCategory = async (category: Category) => {
    categoryMessage = null;
    try {
      const saved = await ledgerState.saveCategory({
        id: category.id,
        name: editName,
        kind: category.kind,
        parentId: editParentId || null,
        color: editColor,
        icon: editIcon,
        archived: category.archived,
      });
      editingCategoryId = null;
      categoryMessage = `カテゴリ「${ledgerState.getCategoryName(saved.id)}」を更新しました。`;
    } catch (err) {
      categoryMessage =
        err instanceof Error ? err.message : "カテゴリの更新に失敗しました。";
    }
  };

  let budgetCategoryId = $state("");
  let budgetYearMonth = $state("");
  let budgetLimitInput = $state("50000");
  let budgetMessage = $state<string | null>(null);

  const handleAddCategory = async (event: SubmitEvent) => {
    event.preventDefault();
    categoryMessage = null;
    try {
      const saved = await ledgerState.saveCategory({
        name: categoryName,
        kind: categoryKind,
        parentId: categoryParentId || null,
        color: categoryColor,
        icon: categoryIcon,
      });
      categoryName = "";
      categoryParentId = "";
      categoryMessage = `カテゴリ「${ledgerState.getCategoryName(saved.id)}」を追加しました。`;
    } catch (err) {
      categoryMessage =
        err instanceof Error ? err.message : "カテゴリの追加に失敗しました。";
    }
  };

  const handleAddBudget = async (event: SubmitEvent) => {
    event.preventDefault();
    budgetMessage = null;
    const limit = Number(budgetLimitInput);
    if (!Number.isFinite(limit) || limit <= 0) {
      budgetMessage = "予算額は 0 より大きい数値で入力してください。";
      return;
    }
    try {
      await ledgerState.saveBudget({
        categoryId: budgetCategoryId || undefined,
        yearMonth: budgetYearMonth || undefined,
        limitAmount: limit,
      });
      budgetMessage = "予算設定を保存しました。";
    } catch (err) {
      budgetMessage =
        err instanceof Error ? err.message : "予算の保存に失敗しました。";
    }
  };
</script>

<article class="no-margin settings-section">
  <h5>カテゴリ管理（大カテゴリ・小カテゴリ対応）</h5>
  <hr class="medium" />

  {#if categoryMessage}
    <p class="small-text no-margin">{categoryMessage}</p>
  {/if}

  <form class="grid" onsubmit={(e) => void handleAddCategory(e)} novalidate>
    <div class="s12 m4">
      <div class="field label border no-margin">
        <input
          type="text"
          id="new-category-name"
          bind:value={categoryName}
          placeholder=" "
        />
        <label for="new-category-name" class:active={categoryName.length > 0}>
          新規カテゴリ名
        </label>
      </div>
    </div>
    <div class="s6 m2">
      <div class="field label suffix border no-margin">
        <select
          id="new-category-kind"
          bind:value={categoryKind}
          onchange={() => (categoryParentId = "")}
        >
          <option value="expense">支出</option>
          <option value="income">収入</option>
        </select>
        <label for="new-category-kind" class="active">区分</label>
        <i aria-hidden="true">arrow_drop_down</i>
      </div>
    </div>
    <div class="s6 m3">
      <div class="field label suffix border no-margin">
        <select id="new-category-parent" bind:value={categoryParentId}>
          <option value="">なし（大カテゴリ）</option>
          {#each addParentCandidates as parent (parent.id)}
            <option value={parent.id}>親: {parent.name}</option>
          {/each}
        </select>
        <label for="new-category-parent" class="active">親カテゴリ</label>
        <i aria-hidden="true">arrow_drop_down</i>
      </div>
    </div>
    <div class="s4 m1">
      <label class="cat-color-picker" for="new-category-color">
        <span class="small-text">色</span>
        <input
          type="color"
          id="new-category-color"
          class="cat-color-swatch"
          bind:value={categoryColor}
        />
      </label>
    </div>
    <div class="s8 m2 row middle-align">
      <button type="submit" class="primary max">
        <i aria-hidden="true">add</i>
        <span>追加</span>
      </button>
    </div>
  </form>

  <div class="border category-list" role="list">
    {#each orderedAllCategories as item (item.category.id)}
      {@const category = item.category}
      {@const editParentOptions = ledgerState.sortedCategories.filter(
        (c) =>
          !c.archived &&
          c.kind === category.kind &&
          !c.parentId &&
          c.id !== category.id,
      )}
      <div
        class="category-item-row"
        class:child-row={item.depth === 1}
        role="listitem"
      >
        {#if editingCategoryId === category.id}
          <div class="category-edit-grid">
            <input
              type="color"
              aria-label="カテゴリ色"
              class="cat-color-inline"
              bind:value={editColor}
            />
            <input
              type="text"
              aria-label="カテゴリ名"
              class="cat-name-inline"
              bind:value={editName}
            />
            <select
              aria-label="親カテゴリ"
              class="cat-parent-inline"
              bind:value={editParentId}
            >
              <option value="">親なし（大カテゴリ）</option>
              {#each editParentOptions as parent (parent.id)}
                <option value={parent.id}>親: {parent.name}</option>
              {/each}
            </select>
            <div class="category-edit-buttons">
              <button
                type="button"
                class="primary small"
                onclick={() => void handleSaveEditCategory(category)}
              >
                保存
              </button>
              <button
                type="button"
                class="transparent small"
                onclick={() => (editingCategoryId = null)}
              >
                取消
              </button>
            </div>
          </div>
        {:else}
          <div class="category-label-block">
            <span class="cat-dot" style:background-color={category.color}
            ></span>
            <span class="category-name-text">
              {#if item.depth === 1}
                <span class="small-text">└ </span>
              {/if}
              <span class="bold">{item.label}</span>
              <span class="small-text">
                （{category.kind === "expense"
                  ? "支出"
                  : "収入"}{category.archived ? "・アーカイブ" : ""}）
              </span>
            </span>
          </div>
          <div class="category-row-actions">
            <button
              type="button"
              class="circle transparent small"
              aria-label={`${item.label} を上へ移動`}
              onclick={() => void ledgerState.moveCategory(category.id, "up")}
            >
              <i aria-hidden="true">arrow_upward</i>
            </button>
            <button
              type="button"
              class="circle transparent small"
              aria-label={`${item.label} を下へ移動`}
              onclick={() => void ledgerState.moveCategory(category.id, "down")}
            >
              <i aria-hidden="true">arrow_downward</i>
            </button>
            <button
              type="button"
              class="circle transparent small"
              aria-label={`${item.label} を編集`}
              onclick={() => startEditCategory(category)}
            >
              <i aria-hidden="true">edit</i>
            </button>
            <button
              type="button"
              class="transparent small"
              onclick={() =>
                void ledgerState.toggleCategoryArchived(category.id)}
            >
              {category.archived ? "復元" : "アーカイブ"}
            </button>
          </div>
        {/if}
      </div>
    {/each}
  </div>

  {#if ledgerState.currentMonthCategoryExpenses.length > 0}
    <div class="category-progress-box">
      <div class="bold small-text">
        {ledgerState.selectedYearMonth} のカテゴリ別支出バランス
      </div>
      <div class="category-progress-list">
        {#each ledgerState.currentMonthCategoryExpenses as item (item.categoryId)}
          <div class="category-progress-item">
            <div class="row no-margin">
              <span class="cat-dot" style:background-color={item.color}></span>
              <span class="max bold small-text">{item.categoryName}</span>
              <span class="small-text">
                ¥{item.amount.toLocaleString()}（{item.percentage}%・{item.transactionCount}件）
              </span>
            </div>
            <div class="progress-track" aria-hidden="true">
              <div
                class="progress-fill"
                style:width={`${Math.min(100, item.percentage)}%`}
                style:background-color={item.color}
              ></div>
            </div>
          </div>
        {/each}
      </div>
    </div>
  {/if}
</article>

<article class="no-margin settings-section">
  <h5>予算設定</h5>
  <hr class="medium" />

  {#if budgetMessage}
    <p class="small-text no-margin">{budgetMessage}</p>
  {/if}

  <form class="grid" onsubmit={(e) => void handleAddBudget(e)} novalidate>
    <div class="s12 m4">
      <div class="field label suffix border no-margin">
        <select id="budget-category-select" bind:value={budgetCategoryId}>
          <option value="">全体支出予算</option>
          {#each ledgerState.getOrderedCategoriesByKind("expense") as item (item.category.id)}
            <option value={item.category.id}>
              {item.depth === 1 ? `　└ ${item.label}` : item.label}
            </option>
          {/each}
        </select>
        <label for="budget-category-select" class="active">対象カテゴリ</label>
        <i aria-hidden="true">arrow_drop_down</i>
      </div>
    </div>
    <div class="s6 m3">
      <div class="field label border no-margin">
        <input
          type="month"
          id="budget-month-input"
          bind:value={budgetYearMonth}
          placeholder=" "
        />
        <label for="budget-month-input" class="active">
          対象月（空=毎月）
        </label>
      </div>
    </div>
    <div class="s6 m3">
      <div class="field label border no-margin">
        <input
          type="number"
          id="budget-limit-input"
          min="1"
          step="100"
          bind:value={budgetLimitInput}
          placeholder=" "
        />
        <label for="budget-limit-input" class="active">上限額（円）</label>
      </div>
    </div>
    <div class="s12 m2 row middle-align">
      <button type="submit" class="primary max">保存</button>
    </div>
  </form>

  {#if ledgerState.budgets.length > 0}
    <div class="border budget-list" role="list">
      {#each ledgerState.budgets as budget (budget.id)}
        <div class="budget-row" role="listitem">
          <div class="budget-label">
            <span class="bold">
              {budget.categoryId
                ? ledgerState.getCategoryName(budget.categoryId)
                : "全体支出"}
            </span>
            <span class="small-text">
              （{budget.yearMonth ?? "毎月共通"}）
            </span>
            <span>— 上限 ¥{budget.limitAmount.toLocaleString()}</span>
          </div>
          <button
            type="button"
            class="circle transparent small error-text"
            aria-label="予算を削除"
            onclick={() => void ledgerState.deleteBudget(budget.id)}
          >
            <i aria-hidden="true">delete</i>
          </button>
        </div>
      {/each}
    </div>
  {/if}
</article>

<style lang="scss">
  .settings-section {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .category-list,
  .budget-list {
    max-block-size: 22rem;
    overflow-y: auto;
    border-radius: 0.75rem;
    background-color: var(--surface);
  }

  .category-item-row,
  .budget-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.65rem 0.75rem;
    border-bottom: 1px solid var(--outline-variant);
  }

  .category-item-row.child-row {
    padding-inline-start: 1.5rem;
    background-color: var(--surface-container-lowest);
  }

  .category-item-row:last-child,
  .budget-row:last-child {
    border-bottom: none;
  }

  .category-label-block {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex: 1 1 11rem;
    min-inline-size: 0;
  }

  .category-name-text,
  .budget-label {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .category-row-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.15rem;
  }

  .category-edit-grid {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    inline-size: 100%;
  }

  .cat-color-inline {
    inline-size: 2rem;
    block-size: 2rem;
    border: none;
    background: transparent;
    cursor: pointer;
    flex-shrink: 0;
  }

  .cat-name-inline,
  .cat-parent-inline {
    font: inherit;
    padding: 0.3rem 0.5rem;
    border-radius: 0.375rem;
    border: 1px solid var(--outline);
    background-color: var(--surface);
    color: var(--on-surface);
    flex: 1 1 8rem;
    min-inline-size: 0;
  }

  .category-edit-buttons {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  .category-progress-box {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    padding: 0.75rem 1rem;
    border-radius: 0.75rem;
    background-color: var(--surface-container-low);
  }

  .category-progress-list {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .category-progress-item {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .progress-track {
    block-size: 0.45rem;
    border-radius: 999px;
    background-color: var(--surface-variant);
    overflow: hidden;
  }

  .progress-fill {
    block-size: 100%;
    border-radius: 999px;
  }

  .cat-dot {
    inline-size: 0.875rem;
    block-size: 0.875rem;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .cat-color-picker {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.35rem;
    min-block-size: 3rem;
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--outline);
    border-radius: 0.5rem;
    cursor: pointer;
  }

  .cat-color-swatch {
    inline-size: 1.75rem;
    block-size: 1.5rem;
    padding: 0;
    border: 1px solid var(--outline-variant);
    border-radius: 0.25rem;
    background: transparent;
    cursor: pointer;
  }
</style>
