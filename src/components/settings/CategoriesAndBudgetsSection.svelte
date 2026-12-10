<script lang="ts">
  import type { Category, CategoryKind } from "../../core/types";
  import { ledgerState } from "../../states/ledgerState.svelte";

  let categoryName = $state("");
  let categoryKind = $state<CategoryKind>("expense");
  let categoryColor = $state("#e57373");
  let categoryIcon = $state("category");
  let categoryMessage = $state<string | null>(null);

  let editingCategoryId = $state<string | null>(null);
  let editName = $state("");
  let editColor = $state("#e57373");
  let editIcon = $state("category");

  const startEditCategory = (category: Category) => {
    editingCategoryId = category.id;
    editName = category.name;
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
        color: editColor,
        icon: editIcon,
        archived: category.archived,
      });
      editingCategoryId = null;
      categoryMessage = `カテゴリ「${saved.name}」を更新しました。`;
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
        color: categoryColor,
        icon: categoryIcon,
      });
      categoryName = "";
      categoryMessage = `カテゴリ「${saved.name}」を追加しました。`;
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
  <h5>カテゴリ管理</h5>
  <hr class="medium" />

  {#if categoryMessage}
    <p class="small-text">{categoryMessage}</p>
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
    <div class="s6 m3">
      <div class="field label suffix border no-margin">
        <select id="new-category-kind" bind:value={categoryKind}>
          <option value="expense">支出</option>
          <option value="income">収入</option>
        </select>
        <label for="new-category-kind" class="active">区分</label>
        <i aria-hidden="true">arrow_drop_down</i>
      </div>
    </div>
    <div class="s6 m2">
      <div class="field label border no-margin">
        <input
          type="color"
          id="new-category-color"
          bind:value={categoryColor}
        />
        <label for="new-category-color" class="active">色</label>
      </div>
    </div>
    <div class="s12 m3 row middle-align">
      <button type="submit" class="primary max">
        <i aria-hidden="true">add</i>
        <span>追加</span>
      </button>
    </div>
  </form>

  <ul class="list border category-list">
    {#each ledgerState.sortedCategories as category (category.id)}
      <li class="row wrap no-margin category-item-row">
        {#if editingCategoryId === category.id}
          <input
            type="color"
            aria-label="カテゴリ色"
            class="cat-color-inline"
            bind:value={editColor}
          />
          <input
            type="text"
            aria-label="カテゴリ名"
            class="cat-name-inline max"
            bind:value={editName}
          />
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
        {:else}
          <span class="cat-dot" style:background-color={category.color}></span>
          <span class="max">
            {category.name}
            <span class="small-text">
              （{category.kind === "expense"
                ? "支出"
                : "収入"}{category.archived ? "・アーカイブ" : ""}）
            </span>
          </span>
          <button
            type="button"
            class="circle transparent small"
            aria-label={`${category.name} を上へ移動`}
            onclick={() => void ledgerState.moveCategory(category.id, "up")}
          >
            <i aria-hidden="true">arrow_upward</i>
          </button>
          <button
            type="button"
            class="circle transparent small"
            aria-label={`${category.name} を下へ移動`}
            onclick={() => void ledgerState.moveCategory(category.id, "down")}
          >
            <i aria-hidden="true">arrow_downward</i>
          </button>
          <button
            type="button"
            class="circle transparent small"
            aria-label={`${category.name} を編集`}
            onclick={() => startEditCategory(category)}
          >
            <i aria-hidden="true">edit</i>
          </button>
          <button
            type="button"
            class="transparent small"
            onclick={() => void ledgerState.toggleCategoryArchived(category.id)}
          >
            {category.archived ? "復元" : "アーカイブ"}
          </button>
        {/if}
      </li>
    {/each}
  </ul>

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
    <p class="small-text">{budgetMessage}</p>
  {/if}

  <form class="grid" onsubmit={(e) => void handleAddBudget(e)} novalidate>
    <div class="s12 m4">
      <div class="field label suffix border no-margin">
        <select id="budget-category-select" bind:value={budgetCategoryId}>
          <option value="">全体支出予算</option>
          {#each ledgerState.expenseCategories as category (category.id)}
            <option value={category.id}>{category.name}</option>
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
    <ul class="list border">
      {#each ledgerState.budgets as budget (budget.id)}
        <li class="row no-margin">
          <div class="max">
            <span class="bold">
              {budget.categoryId
                ? ledgerState.getCategoryName(budget.categoryId)
                : "全体支出"}
            </span>
            <span class="small-text">
              （{budget.yearMonth ?? "毎月共通"}）
            </span>
            — 上限 ¥{budget.limitAmount.toLocaleString()}
          </div>
          <button
            type="button"
            class="circle transparent small error-text"
            aria-label="予算を削除"
            onclick={() => void ledgerState.deleteBudget(budget.id)}
          >
            <i aria-hidden="true">delete</i>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</article>

<style lang="scss">
  .settings-section {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .category-list {
    max-block-size: 20rem;
    overflow-y: auto;
  }

  .category-item-row {
    gap: 0.35rem;
  }

  .cat-color-inline {
    inline-size: 2rem;
    block-size: 2rem;
    border: none;
    background: transparent;
    cursor: pointer;
  }

  .cat-name-inline {
    font: inherit;
    padding: 0.25rem 0.5rem;
    border-radius: 0.375rem;
    border: 1px solid var(--outline);
    background-color: var(--surface);
    color: var(--on-surface);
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
</style>
