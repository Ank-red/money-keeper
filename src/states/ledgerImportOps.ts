/**
 * 家計簿台帳のインポート永続化・マッピング適用・名寄せコミット処理モジュール
 */

import {
  type ConnectorImportSummary,
  type ConnectorResult,
  filterMissingSuggestedAccounts,
  filterMissingSuggestedCategories,
} from "../core/connectorContract.ts";
import type { MoneyKeeperDatabase } from "../core/db.ts";
import {
  type AccountMappingDraft,
  applyMappingsToRawEvents,
  buildAccountMappingRuleId,
  buildCategoryMappingRuleId,
  type CategoryMappingDraft,
  normalizeMappingKey,
  parseCategoryNameSpec,
  pickCategoryColor,
} from "../core/importMapping.ts";
import {
  type ImportReconcilePreview,
  previewRawEventImport,
  type ReconcileOptions,
} from "../core/reconciler.ts";
import type {
  Account,
  AccountCategory,
  Category,
  CategoryKind,
  ImportMappingRule,
  RawEvent,
  Transaction,
} from "../core/types.ts";
import { DEFAULT_ACCOUNT_CATEGORY_IDS } from "../core/types.ts";
import {
  safeDeepClone,
  type SaveAccountInput,
  type SaveCategoryInput,
} from "./ledgerHelpers.svelte.ts";

/** インポートコミット操作に必要な状態アクセス契約 */
export interface LedgerImportOpsContext {
  database: MoneyKeeperDatabase;
  accounts: Account[];
  accountCategories: AccountCategory[];
  readonly accountCategoriesById: Map<string, AccountCategory>;
  readonly sortedAccountCategories: AccountCategory[];
  categories: Category[];
  rawEvents: RawEvent[];
  transactions: Transaction[];
  importMappingRules: ImportMappingRule[];
  saveAccount(input: SaveAccountInput): Promise<Account>;
  saveCategory(input: SaveCategoryInput): Promise<Category>;
  refresh(): Promise<void>;
}

/** 新規 RawEvent 群を既存台帳と名寄せして IndexedDB およびメモリ状態へ一括コミットする */
export async function commitImportedRawEventsOp(
  ctx: LedgerImportOpsContext,
  incomingRawEvents: readonly RawEvent[],
  options: ReconcileOptions = {},
): Promise<ImportReconcilePreview> {
  const cleanIncoming = safeDeepClone(incomingRawEvents);
  const preview = previewRawEventImport(
    cleanIncoming,
    safeDeepClone(ctx.transactions),
    safeDeepClone(ctx.rawEvents),
    {
      accounts: safeDeepClone(ctx.accounts),
      accountCategories: safeDeepClone(ctx.accountCategories),
      categories: safeDeepClone(ctx.categories),
      ...options,
    },
  );

  const upsertList = [
    ...preview.transactionsToUpdate,
    ...preview.transactionsToCreate,
  ];
  const cleanAcceptedRaws = safeDeepClone(preview.acceptedRawEvents);
  const cleanUpserts = safeDeepClone(upsertList);

  await ctx.database.transaction(
    "rw",
    [ctx.database.rawEvents, ctx.database.transactions],
    async () => {
      if (cleanAcceptedRaws.length > 0) {
        await ctx.database.rawEvents.bulkPut(cleanAcceptedRaws);
      }
      if (preview.transactionIdsToRemove.length > 0) {
        await ctx.database.transactions.bulkDelete(
          preview.transactionIdsToRemove,
        );
      }
      if (cleanUpserts.length > 0) {
        await ctx.database.transactions.bulkPut(cleanUpserts);
      }
    },
  );

  // 全テーブル再読込を避け、メモリ上の配列を 1 回だけ差し替えて高速反映する
  if (cleanAcceptedRaws.length > 0) {
    const nextRawMap = new Map<string, RawEvent>(
      ctx.rawEvents.map((ev) => [ev.id, ev]),
    );
    for (const ev of cleanAcceptedRaws) {
      nextRawMap.set(ev.id, ev);
    }
    ctx.rawEvents = Array.from(nextRawMap.values());
  }

  if (preview.transactionIdsToRemove.length > 0 || cleanUpserts.length > 0) {
    const removeSet = new Set(preview.transactionIdsToRemove);
    const updatedMap = new Map<string, Transaction>(
      cleanUpserts.map((tx) => [tx.id, tx]),
    );
    const nextTransactions: Transaction[] = [];
    for (const tx of ctx.transactions) {
      if (removeSet.has(tx.id)) {
        continue;
      }
      const replaced = updatedMap.get(tx.id);
      if (replaced) {
        nextTransactions.push(replaced);
        updatedMap.delete(tx.id);
      } else {
        nextTransactions.push(tx);
      }
    }
    for (const created of updatedMap.values()) {
      nextTransactions.push(created);
    }
    ctx.transactions = nextTransactions;
  }

  return preview;
}

/**
 * 確定した口座・カテゴリマッピングドラフトを永続化し、コネクター結果を一括取り込みする
 */
export async function commitMappedConnectorResultOp(
  ctx: LedgerImportOpsContext,
  result: ConnectorResult,
  options: {
    accountDrafts: readonly AccountMappingDraft[];
    categoryDrafts: readonly CategoryMappingDraft[];
    defaultAccountId?: string | null;
    selectedEventIds?: ReadonlySet<string>;
  },
): Promise<ConnectorImportSummary> {
  const now = new Date().toISOString();
  const createdAccountNames: string[] = [];
  const createdCategoryNames: string[] = [];
  const newAccountsToPersist: Account[] = [];
  const newCategoriesToPersist: Category[] = [];
  const rulesToPersist: ImportMappingRule[] = [];

  const accountMap = new Map<string, string | null>();
  const categoryMap = new Map<string, string | null>();

  let nextAccSortOrder =
    ctx.accounts.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1;
  const existingAccByNormName = new Map(
    ctx.accounts.map((a) => [normalizeMappingKey(a.name), a]),
  );

  for (const draft of options.accountDrafts) {
    const normKey = normalizeMappingKey(draft.sourceKey);
    const ruleId = buildAccountMappingRuleId(draft.sourceKey);

    if (draft.action === "unlinked") {
      accountMap.set(normKey, null);
      rulesToPersist.push({
        id: ruleId,
        kind: "account",
        sourceKey: draft.sourceKey,
        action: "unlinked",
        targetId: null,
        accountCategoryId: draft.accountCategoryId,
        icon: draft.icon,
        updatedAt: now,
      });
    } else if (draft.action === "merge" && draft.targetId) {
      accountMap.set(normKey, draft.targetId);
      rulesToPersist.push({
        id: ruleId,
        kind: "account",
        sourceKey: draft.sourceKey,
        action: "merge",
        targetId: draft.targetId,
        accountCategoryId: draft.accountCategoryId,
        icon: draft.icon,
        updatedAt: now,
      });
    } else {
      const already = existingAccByNormName.get(normKey);
      if (already) {
        accountMap.set(normKey, already.id);
        rulesToPersist.push({
          id: ruleId,
          kind: "account",
          sourceKey: draft.sourceKey,
          action: "merge",
          targetId: already.id,
          accountCategoryId: already.categoryId,
          icon: already.icon,
          updatedAt: now,
        });
      } else {
        const resolvedCategoryId = ctx.accountCategoriesById.has(
          draft.accountCategoryId,
        )
          ? draft.accountCategoryId
          : (ctx.sortedAccountCategories[0]?.id ??
            DEFAULT_ACCOUNT_CATEGORY_IDS.bankCash);
        const created: Account = {
          id: crypto.randomUUID(),
          name: draft.sourceKey.trim(),
          categoryId: resolvedCategoryId,
          initialBalance: 0,
          linkedAccountId: null,
          linkBehavior: "none",
          icon: draft.icon || "account_balance_wallet",
          sortOrder: nextAccSortOrder++,
          archived: false,
          createdAt: now,
          updatedAt: now,
        };
        newAccountsToPersist.push(created);
        existingAccByNormName.set(normKey, created);
        createdAccountNames.push(created.name);
        accountMap.set(normKey, created.id);
        rulesToPersist.push({
          id: ruleId,
          kind: "account",
          sourceKey: draft.sourceKey,
          action: "merge",
          targetId: created.id,
          accountCategoryId: created.categoryId,
          icon: created.icon,
          updatedAt: now,
        });
      }
    }
  }

  let nextExpSortOrder =
    ctx.categories
      .filter((c) => c.kind === "expense")
      .reduce((max, c) => Math.max(max, c.sortOrder), 0) + 1;
  let nextIncSortOrder =
    ctx.categories
      .filter((c) => c.kind === "income")
      .reduce((max, c) => Math.max(max, c.sortOrder), 100) + 1;

  // 既存＋本インポート内で作成したカテゴリを `(kind, parentId ?? "", normName)` で即時索引化（同名自動合流用）
  const catByCompositeKey = new Map<string, Category>();
  const catById = new Map<string, Category>();
  const registerCat = (cat: Category) => {
    catById.set(cat.id, cat);
    const compKey = `${cat.kind}:${cat.parentId ?? ""}:${normalizeMappingKey(cat.name)}`;
    if (!catByCompositeKey.has(compKey)) {
      catByCompositeKey.set(compKey, cat);
    }
  };
  for (const cat of ctx.categories) {
    if (!cat.archived) {
      registerCat(cat);
    }
  }

  const ensureCategoryInBatch = (
    specText: string,
    kind: CategoryKind,
    color: string,
    icon: string,
  ): Category | null => {
    const parsed = parseCategoryNameSpec(specText);
    if (!parsed) {
      return null;
    }
    let parentId: string | null = null;
    if (parsed.parentName) {
      const parentKey = `${kind}::${normalizeMappingKey(parsed.parentName)}`;
      let parentCat = catByCompositeKey.get(parentKey);
      if (!parentCat) {
        parentCat = {
          id: crypto.randomUUID(),
          name: parsed.parentName,
          kind,
          parentId: null,
          color: color || pickCategoryColor(parsed.parentName),
          icon: icon || (kind === "income" ? "payments" : "category"),
          sortOrder:
            kind === "income" ? nextIncSortOrder++ : nextExpSortOrder++,
          archived: false,
        };
        newCategoriesToPersist.push(parentCat);
        registerCat(parentCat);
        createdCategoryNames.push(parentCat.name);
      }
      parentId = parentCat.id;
    }
    const targetKey = `${kind}:${parentId ?? ""}:${normalizeMappingKey(parsed.name)}`;
    const existingTarget = catByCompositeKey.get(targetKey);
    if (existingTarget) {
      return existingTarget;
    }
    const created: Category = {
      id: crypto.randomUUID(),
      name: parsed.name,
      kind,
      parentId,
      color: color || pickCategoryColor(parsed.name),
      icon: icon || (kind === "income" ? "payments" : "category"),
      sortOrder: kind === "income" ? nextIncSortOrder++ : nextExpSortOrder++,
      archived: false,
    };
    newCategoriesToPersist.push(created);
    registerCat(created);
    createdCategoryNames.push(
      parsed.parentName
        ? `${parsed.parentName} / ${created.name}`
        : created.name,
    );
    return created;
  };

  for (const draft of options.categoryDrafts) {
    const normKey = `${draft.categoryKind}:${normalizeMappingKey(draft.sourceKey)}`;
    const ruleId = buildCategoryMappingRuleId(
      draft.sourceKey,
      draft.categoryKind,
    );

    if (draft.action === "uncategorized") {
      categoryMap.set(normKey, null);
      rulesToPersist.push({
        id: ruleId,
        kind: "category",
        sourceKey: draft.sourceKey,
        categoryKind: draft.categoryKind,
        action: "uncategorized",
        targetId: null,
        color: draft.color,
        icon: draft.icon,
        updatedAt: now,
      });
    } else if (draft.action === "merge" && draft.targetId) {
      categoryMap.set(normKey, draft.targetId);
      rulesToPersist.push({
        id: ruleId,
        kind: "category",
        sourceKey: draft.sourceKey,
        categoryKind: draft.categoryKind,
        action: "merge",
        targetId: draft.targetId,
        color: draft.color,
        icon: draft.icon,
        updatedAt: now,
      });
    } else {
      const specText = (draft.customCategoryName || draft.sourceKey).trim();
      const resolved = ensureCategoryInBatch(
        specText,
        draft.categoryKind,
        draft.color,
        draft.icon,
      );
      if (!resolved) {
        categoryMap.set(normKey, null);
        rulesToPersist.push({
          id: ruleId,
          kind: "category",
          sourceKey: draft.sourceKey,
          categoryKind: draft.categoryKind,
          action: "uncategorized",
          targetId: null,
          color: draft.color,
          icon: draft.icon,
          updatedAt: now,
        });
      } else {
        categoryMap.set(normKey, resolved.id);
        rulesToPersist.push({
          id: ruleId,
          kind: "category",
          sourceKey: draft.sourceKey,
          categoryKind: draft.categoryKind,
          action: "custom_name",
          targetId: resolved.id,
          customCategoryName: specText,
          color: resolved.color,
          icon: resolved.icon,
          updatedAt: now,
        });
      }
    }
  }

  if (
    newAccountsToPersist.length > 0 ||
    newCategoriesToPersist.length > 0 ||
    rulesToPersist.length > 0
  ) {
    await ctx.database.transaction(
      "rw",
      [
        ctx.database.accounts,
        ctx.database.categories,
        ctx.database.importMappingRules,
      ],
      async () => {
        if (newAccountsToPersist.length > 0) {
          await ctx.database.accounts.bulkPut(
            safeDeepClone(newAccountsToPersist),
          );
        }
        if (newCategoriesToPersist.length > 0) {
          await ctx.database.categories.bulkPut(
            safeDeepClone(newCategoriesToPersist),
          );
        }
        if (rulesToPersist.length > 0) {
          await ctx.database.importMappingRules.bulkPut(
            safeDeepClone(rulesToPersist),
          );
        }
      },
    );

    if (newAccountsToPersist.length > 0) {
      ctx.accounts = [...ctx.accounts, ...newAccountsToPersist];
    }
    if (newCategoriesToPersist.length > 0) {
      ctx.categories = [...ctx.categories, ...newCategoriesToPersist];
    }
    if (rulesToPersist.length > 0) {
      const ruleMap = new Map(ctx.importMappingRules.map((r) => [r.id, r]));
      for (const r of rulesToPersist) {
        ruleMap.set(r.id, r);
      }
      ctx.importMappingRules = Array.from(ruleMap.values());
    }
  }

  const selectedEvents = options.selectedEventIds
    ? result.events.filter((ev) => options.selectedEventIds?.has(ev.id))
    : result.events;

  const mappedEvents = applyMappingsToRawEvents(
    selectedEvents,
    accountMap,
    categoryMap,
    options.defaultAccountId,
  );

  const preview = await commitImportedRawEventsOp(ctx, mappedEvents, {
    defaultAccountId: options.defaultAccountId,
  });

  return {
    connectorId: result.connectorId,
    extractedCount: mappedEvents.length,
    acceptedRawCount: preview.acceptedRawEvents.length,
    createdTransactionCount: preview.transactionsToCreate.length,
    updatedTransactionCount: preview.transactionsToUpdate.length,
    duplicateSkippedCount: preview.skippedAlreadyImportedCount,
    discardedCount: result.discarded.length,
    createdAccountNames,
    createdCategoryNames,
    warnings: [...result.warnings],
  };
}

/** コネクター結果の未登録口座・カテゴリを自動補完した上で台帳へ一括取り込みする */
export async function commitConnectorResultOp(
  ctx: LedgerImportOpsContext,
  result: ConnectorResult,
  options: {
    defaultAccountId?: string;
    autoCreateMissing?: boolean;
    selectedEventIds?: ReadonlySet<string>;
  } = {},
): Promise<ConnectorImportSummary> {
  const autoCreate = options.autoCreateMissing ?? true;
  const createdAccountNames: string[] = [];
  const createdCategoryNames: string[] = [];

  if (autoCreate) {
    const missingAccounts = filterMissingSuggestedAccounts(
      result.suggestedAccounts,
      ctx.accounts,
    );
    for (const acc of missingAccounts) {
      const saved = await ctx.saveAccount({
        name: acc.name,
        categoryId: acc.categoryId,
        initialBalance: 0,
        icon: acc.icon,
      });
      createdAccountNames.push(saved.name);
    }

    const missingCategories = filterMissingSuggestedCategories(
      result.suggestedCategories,
      ctx.categories,
    );
    for (const cat of missingCategories) {
      const saved = await ctx.saveCategory({
        name: cat.name,
        kind: cat.kind,
        color: cat.color ?? "#90a4ae",
        icon: cat.icon ?? "category",
      });
      createdCategoryNames.push(saved.name);
    }
  }

  const accountByName = new Map(
    ctx.accounts.map((a) => [a.name.trim().toLowerCase(), a.id]),
  );

  const targetEvents = (
    options.selectedEventIds
      ? result.events.filter((ev) => options.selectedEventIds?.has(ev.id))
      : result.events
  ).map((ev) => {
    const cloned = safeDeepClone(ev);
    const hint =
      typeof cloned.payload.accountNameHint === "string"
        ? cloned.payload.accountNameHint.trim().toLowerCase()
        : "";
    if (hint && accountByName.has(hint)) {
      cloned.accountId = accountByName.get(hint);
    } else if (!cloned.accountId && options.defaultAccountId) {
      cloned.accountId = options.defaultAccountId;
    }
    return cloned;
  });

  const preview = await commitImportedRawEventsOp(ctx, targetEvents, {
    defaultAccountId: options.defaultAccountId,
  });

  return {
    connectorId: result.connectorId,
    extractedCount: targetEvents.length,
    acceptedRawCount: preview.acceptedRawEvents.length,
    createdTransactionCount: preview.transactionsToCreate.length,
    updatedTransactionCount: preview.transactionsToUpdate.length,
    duplicateSkippedCount: preview.skippedAlreadyImportedCount,
    discardedCount: result.discarded.length,
    createdAccountNames,
    createdCategoryNames,
    warnings: [...result.warnings],
  };
}
