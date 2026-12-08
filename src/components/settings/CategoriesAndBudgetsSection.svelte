<script lang="ts">
  import type { CategoryKind } from "../../core/types";
  import { ledgerState } from "../../states/ledgerState.svelte";

  let categoryName = $state("");
  let categoryKind = $state<CategoryKind>("expense");
  let categoryColor = $state("#e57373");
  let categoryIcon = $state("category");
  let categoryMessage = $state<string | null>(null);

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
  <h5 class="no-margin">カテゴリ管理</h5>
  <hr class="medium" />

  {#if categoryMessage}
    <p class="small-text no-margin">{categoryMessage}</p>
  {/if}

  <form
    class="grid no-margin"
    onsubmit={(e) => void handleAddCategory(e)}
    novalidate
  >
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

  <ul class="list border no-margin category-list">
    {#each ledgerState.sortedCategories as category (category.id)}
      <li class="row no-margin">
        <span class="cat-dot" style:background-color={category.color}></span>
        <span class="max">
          {category.name}
          <span class="small-text">
            （{category.kind === "expense" ? "支出" : "収入"}{category.archived
              ? "・アーカイブ"
              : ""}）
          </span>
        </span>
        <button
          type="button"
          class="transparent small"
          onclick={() => void ledgerState.toggleCategoryArchived(category.id)}
        >
          {category.archived ? "復元" : "アーカイブ"}
        </button>
      </li>
    {/each}
  </ul>
</article>

<article class="no-margin settings-section">
  <h5 class="no-margin">予算設定</h5>
  <hr class="medium" />

  {#if budgetMessage}
    <p class="small-text no-margin">{budgetMessage}</p>
  {/if}

  <form
    class="grid no-margin"
    onsubmit={(e) => void handleAddBudget(e)}
    novalidate
  >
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
    <ul class="list border no-margin">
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
    max-block-size: 16rem;
    overflow-y: auto;
  }

  .cat-dot {
    inline-size: 0.875rem;
    block-size: 0.875rem;
    border-radius: 50%;
    flex-shrink: 0;
  }
</style>
