/**
 * 家計簿台帳の外部データ・コネクター結果インポートおよびマッピング永続化サービス
 */

import type {
  ConnectorImportSummary,
  ConnectorResult,
} from "./connectorContract.ts";
import {
  filterMissingSuggestedAccounts,
  filterMissingSuggestedCategories,
} from "./connectorContract.ts";
import type { MoneyKeeperDatabase } from "./db.ts";
import type {
  AccountMappingDraft,
  CategoryMappingDraft,
} from "./importMapping.ts";
import {
  applyMappingsToRawEvents,
  buildAccountMappingRuleId,
  buildCategoryMappingRuleId,
  normalizeMappingKey,
  parseCategoryNameSpec,
  pickCategoryColor,
} from "./importMapping.ts";
import {
  clonePlainValue,
  persistAccountRecord,
  persistCategoryRecord,
} from "./ledgerCatalog.ts";
import { previewRawEventImport } from "./reconciler.ts";
import type {
  ImportReconcilePreview,
  ReconcileOptions,
} from "./reconcilerModel.ts";
import type {
  Account,
  AccountCategory,
  Category,
  CategoryKind,
  ImportMappingRule,
  RawEvent,
  Transaction,
} from "./types.ts";
import { DEFAULT_ACCOUNT_CATEGORY_IDS } from "./types.ts";

/** インポートコミット処理が参照する台帳状態スナップショット */
export interface LedgerImportSnapshot {
  readonly accounts: readonly Account[];
  readonly accountCategories: readonly AccountCategory[];
  readonly accountCategoriesById: ReadonlyMap<string, AccountCategory>;
  readonly sortedAccountCategories: readonly AccountCategory[];
  readonly categories: readonly Category[];
  readonly rawEvents: readonly RawEvent[];
  readonly transactions: readonly Transaction[];
  readonly importMappingRules: readonly ImportMappingRule[];
}

/** 新規 RawEvent 群を既存台帳と名寄せして IndexedDB へ一括コミットし、更新後の配列を返す */
export async function commitRawEventsToDatabase(
  database: MoneyKeeperDatabase,
  snapshot: Pick<
    LedgerImportSnapshot,
    | "accounts"
    | "accountCategories"
    | "categories"
    | "rawEvents"
    | "transactions"
  >,
  incomingRawEvents: readonly RawEvent[],
  options: ReconcileOptions = {},
): Promise<{
  preview: ImportReconcilePreview;
  rawEvents: RawEvent[];
  transactions: Transaction[];
}> {
  const cleanIncoming = clonePlainValue(incomingRawEvents);
  const preview = previewRawEventImport(
    cleanIncoming,
    clonePlainValue(snapshot.transactions),
    clonePlainValue(snapshot.rawEvents),
    {
      accounts: clonePlainValue(snapshot.accounts),
      accountCategories: clonePlainValue(snapshot.accountCategories),
      categories: clonePlainValue(snapshot.categories),
      ...options,
    },
  );

  const upsertList = [
    ...preview.transactionsToUpdate,
    ...preview.transactionsToCreate,
  ];
  const cleanAcceptedRaws = clonePlainValue(preview.acceptedRawEvents);
  const cleanUpserts = clonePlainValue(upsertList);

  await database.transaction(
    "rw",
    [database.rawEvents, database.transactions],
    async () => {
      if (cleanAcceptedRaws.length > 0) {
        await database.rawEvents.bulkPut(cleanAcceptedRaws);
      }
      if (preview.transactionIdsToRemove.length > 0) {
        await database.transactions.bulkDelete(preview.transactionIdsToRemove);
      }
      if (cleanUpserts.length > 0) {
        await database.transactions.bulkPut(cleanUpserts);
      }
    },
  );

  let nextRawEvents = [...snapshot.rawEvents];
  if (cleanAcceptedRaws.length > 0) {
    const nextRawMap = new Map<string, RawEvent>(
      snapshot.rawEvents.map((ev) => [ev.id, ev]),
    );
    for (const ev of cleanAcceptedRaws) {
      nextRawMap.set(ev.id, ev);
    }
    nextRawEvents = Array.from(nextRawMap.values());
  }

  let nextTransactions = [...snapshot.transactions];
  if (preview.transactionIdsToRemove.length > 0 || cleanUpserts.length > 0) {
    const removeSet = new Set(preview.transactionIdsToRemove);
    const updatedMap = new Map<string, Transaction>(
      cleanUpserts.map((tx) => [tx.id, tx]),
    );
    const builtTransactions: Transaction[] = [];
    for (const tx of snapshot.transactions) {
      if (removeSet.has(tx.id)) continue;
      const replaced = updatedMap.get(tx.id);
      if (replaced) {
        builtTransactions.push(replaced);
        updatedMap.delete(tx.id);
      } else {
        builtTransactions.push(tx);
      }
    }
    for (const created of updatedMap.values()) {
      builtTransactions.push(created);
    }
    nextTransactions = builtTransactions;
  }

  return { preview, rawEvents: nextRawEvents, transactions: nextTransactions };
}

function resolveAccountDraftBatch(
  accountDrafts: readonly AccountMappingDraft[],
  snapshot: Pick<
    LedgerImportSnapshot,
    "accounts" | "accountCategoriesById" | "sortedAccountCategories"
  >,
  now: string,
): {
  accountMap: Map<string, string | null>;
  newAccounts: Account[];
  createdAccountNames: string[];
  accountRules: ImportMappingRule[];
} {
  const accountMap = new Map<string, string | null>();
  const newAccounts: Account[] = [];
  const createdAccountNames: string[] = [];
  const accountRules: ImportMappingRule[] = [];

  let nextAccSortOrder =
    snapshot.accounts.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1;
  const existingAccByNormName = new Map(
    snapshot.accounts.map((a) => [normalizeMappingKey(a.name), a]),
  );

  for (const draft of accountDrafts) {
    const normKey = normalizeMappingKey(draft.sourceKey);
    const ruleId = buildAccountMappingRuleId(draft.sourceKey);

    if (draft.action === "unlinked") {
      accountMap.set(normKey, null);
      accountRules.push({
        id: ruleId,
        kind: "account",
        sourceKey: draft.sourceKey,
        action: "unlinked",
        targetId: null,
        accountCategoryId: draft.accountCategoryId,
        icon: draft.icon,
        updatedAt: now,
      });
      continue;
    }

    if (draft.action === "merge" && draft.targetId) {
      accountMap.set(normKey, draft.targetId);
      accountRules.push({
        id: ruleId,
        kind: "account",
        sourceKey: draft.sourceKey,
        action: "merge",
        targetId: draft.targetId,
        accountCategoryId: draft.accountCategoryId,
        icon: draft.icon,
        updatedAt: now,
      });
      continue;
    }

    const already = existingAccByNormName.get(normKey);
    if (already) {
      accountMap.set(normKey, already.id);
      accountRules.push({
        id: ruleId,
        kind: "account",
        sourceKey: draft.sourceKey,
        action: "merge",
        targetId: already.id,
        accountCategoryId: already.categoryId,
        icon: already.icon,
        updatedAt: now,
      });
      continue;
    }

    const resolvedCategoryId = snapshot.accountCategoriesById.has(
      draft.accountCategoryId,
    )
      ? draft.accountCategoryId
      : (snapshot.sortedAccountCategories[0]?.id ??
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
    newAccounts.push(created);
    existingAccByNormName.set(normKey, created);
    createdAccountNames.push(created.name);
    accountMap.set(normKey, created.id);
    accountRules.push({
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

  return { accountMap, newAccounts, createdAccountNames, accountRules };
}

interface CategoryBatchAllocator {
  catByCompositeKey: Map<string, Category>;
  newCategories: Category[];
  createdCategoryNames: string[];
  nextExpSortOrder: number;
  nextIncSortOrder: number;
}

function allocateCategoryBySpec(
  allocator: CategoryBatchAllocator,
  specText: string,
  options: { kind: CategoryKind; color: string; icon: string },
): Category | null {
  const parsed = parseCategoryNameSpec(specText);
  if (!parsed) return null;

  const { kind, color, icon } = options;
  const registerCat = (cat: Category): void => {
    const compKey = `${cat.kind}:${cat.parentId ?? ""}:${normalizeMappingKey(cat.name)}`;
    if (!allocator.catByCompositeKey.has(compKey)) {
      allocator.catByCompositeKey.set(compKey, cat);
    }
  };

  let parentId: string | null = null;
  if (parsed.parentName) {
    const parentKey = `${kind}::${normalizeMappingKey(parsed.parentName)}`;
    let parentCat = allocator.catByCompositeKey.get(parentKey);
    if (!parentCat) {
      parentCat = {
        id: crypto.randomUUID(),
        name: parsed.parentName,
        kind,
        parentId: null,
        color: color || pickCategoryColor(parsed.parentName),
        icon: icon || (kind === "income" ? "payments" : "category"),
        sortOrder:
          kind === "income"
            ? allocator.nextIncSortOrder++
            : allocator.nextExpSortOrder++,
        archived: false,
      };
      allocator.newCategories.push(parentCat);
      registerCat(parentCat);
      allocator.createdCategoryNames.push(parentCat.name);
    }
    parentId = parentCat.id;
  }

  const targetKey = `${kind}:${parentId ?? ""}:${normalizeMappingKey(parsed.name)}`;
  const existingTarget = allocator.catByCompositeKey.get(targetKey);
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
    sortOrder:
      kind === "income"
        ? allocator.nextIncSortOrder++
        : allocator.nextExpSortOrder++,
    archived: false,
  };
  allocator.newCategories.push(created);
  registerCat(created);
  allocator.createdCategoryNames.push(
    parsed.parentName ? `${parsed.parentName} / ${created.name}` : created.name,
  );
  return created;
}

function resolveCategoryDraftBatch(
  categoryDrafts: readonly CategoryMappingDraft[],
  existingCategories: readonly Category[],
  now: string,
): {
  categoryMap: Map<string, string | null>;
  newCategories: Category[];
  createdCategoryNames: string[];
  categoryRules: ImportMappingRule[];
} {
  const categoryMap = new Map<string, string | null>();
  const categoryRules: ImportMappingRule[] = [];
  const allocator: CategoryBatchAllocator = {
    catByCompositeKey: new Map<string, Category>(),
    newCategories: [],
    createdCategoryNames: [],
    nextExpSortOrder:
      existingCategories
        .filter((c) => c.kind === "expense")
        .reduce((max, c) => Math.max(max, c.sortOrder), 0) + 1,
    nextIncSortOrder:
      existingCategories
        .filter((c) => c.kind === "income")
        .reduce((max, c) => Math.max(max, c.sortOrder), 100) + 1,
  };

  for (const cat of existingCategories) {
    if (cat.archived) continue;
    const compKey = `${cat.kind}:${cat.parentId ?? ""}:${normalizeMappingKey(cat.name)}`;
    if (!allocator.catByCompositeKey.has(compKey)) {
      allocator.catByCompositeKey.set(compKey, cat);
    }
  }

  for (const draft of categoryDrafts) {
    const normKey = `${draft.categoryKind}:${normalizeMappingKey(draft.sourceKey)}`;
    const ruleId = buildCategoryMappingRuleId(
      draft.sourceKey,
      draft.categoryKind,
    );

    if (draft.action === "uncategorized") {
      categoryMap.set(normKey, null);
      categoryRules.push({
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
      continue;
    }

    if (draft.action === "merge" && draft.targetId) {
      categoryMap.set(normKey, draft.targetId);
      categoryRules.push({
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
      continue;
    }

    const specText = (draft.customCategoryName || draft.sourceKey).trim();
    const resolved = allocateCategoryBySpec(allocator, specText, {
      kind: draft.categoryKind,
      color: draft.color,
      icon: draft.icon,
    });
    if (!resolved) {
      categoryMap.set(normKey, null);
      categoryRules.push({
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
      categoryRules.push({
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

  return {
    categoryMap,
    newCategories: allocator.newCategories,
    createdCategoryNames: allocator.createdCategoryNames,
    categoryRules,
  };
}

/** 確定した口座・カテゴリマッピングドラフトを永続化し、コネクター結果を一括取り込みする */
export async function commitMappedConnectorImport(
  database: MoneyKeeperDatabase,
  snapshot: LedgerImportSnapshot,
  result: ConnectorResult,
  options: {
    accountDrafts: readonly AccountMappingDraft[];
    categoryDrafts: readonly CategoryMappingDraft[];
    defaultAccountId?: string | null;
    selectedEventIds?: ReadonlySet<string>;
  },
): Promise<{
  summary: ConnectorImportSummary;
  accounts: Account[];
  categories: Category[];
  importMappingRules: ImportMappingRule[];
  rawEvents: RawEvent[];
  transactions: Transaction[];
}> {
  const now = new Date().toISOString();
  const accBatch = resolveAccountDraftBatch(
    options.accountDrafts,
    snapshot,
    now,
  );
  const catBatch = resolveCategoryDraftBatch(
    options.categoryDrafts,
    snapshot.categories,
    now,
  );
  const rulesToPersist = [...accBatch.accountRules, ...catBatch.categoryRules];

  let nextAccounts = [...snapshot.accounts];
  let nextCategories = [...snapshot.categories];
  let nextRules = [...snapshot.importMappingRules];

  if (
    accBatch.newAccounts.length > 0 ||
    catBatch.newCategories.length > 0 ||
    rulesToPersist.length > 0
  ) {
    await database.transaction(
      "rw",
      [database.accounts, database.categories, database.importMappingRules],
      async () => {
        if (accBatch.newAccounts.length > 0) {
          await database.accounts.bulkPut(
            clonePlainValue(accBatch.newAccounts),
          );
        }
        if (catBatch.newCategories.length > 0) {
          await database.categories.bulkPut(
            clonePlainValue(catBatch.newCategories),
          );
        }
        if (rulesToPersist.length > 0) {
          await database.importMappingRules.bulkPut(
            clonePlainValue(rulesToPersist),
          );
        }
      },
    );

    if (accBatch.newAccounts.length > 0) {
      nextAccounts = [...nextAccounts, ...accBatch.newAccounts];
    }
    if (catBatch.newCategories.length > 0) {
      nextCategories = [...nextCategories, ...catBatch.newCategories];
    }
    if (rulesToPersist.length > 0) {
      const ruleMap = new Map(nextRules.map((r) => [r.id, r]));
      for (const r of rulesToPersist) {
        ruleMap.set(r.id, r);
      }
      nextRules = Array.from(ruleMap.values());
    }
  }

  const selectedEvents = options.selectedEventIds
    ? result.events.filter((ev) => options.selectedEventIds?.has(ev.id))
    : result.events;

  const mappedEvents = applyMappingsToRawEvents(
    selectedEvents,
    accBatch.accountMap,
    catBatch.categoryMap,
    options.defaultAccountId,
  );

  const committed = await commitRawEventsToDatabase(
    database,
    {
      accounts: nextAccounts,
      accountCategories: snapshot.accountCategories,
      categories: nextCategories,
      rawEvents: snapshot.rawEvents,
      transactions: snapshot.transactions,
    },
    mappedEvents,
    { defaultAccountId: options.defaultAccountId },
  );

  return {
    summary: {
      connectorId: result.connectorId,
      extractedCount: mappedEvents.length,
      acceptedRawCount: committed.preview.acceptedRawEvents.length,
      createdTransactionCount: committed.preview.transactionsToCreate.length,
      updatedTransactionCount: committed.preview.transactionsToUpdate.length,
      duplicateSkippedCount: committed.preview.skippedAlreadyImportedCount,
      discardedCount: result.discarded.length,
      createdAccountNames: accBatch.createdAccountNames,
      createdCategoryNames: catBatch.createdCategoryNames,
      warnings: [...result.warnings],
    },
    accounts: nextAccounts,
    categories: nextCategories,
    importMappingRules: nextRules,
    rawEvents: committed.rawEvents,
    transactions: committed.transactions,
  };
}

/** コネクター結果の未登録口座・カテゴリを自動補完した上で台帳へ一括取り込みする */
export async function commitAutoConnectorImport(
  database: MoneyKeeperDatabase,
  snapshot: LedgerImportSnapshot,
  result: ConnectorResult,
  options: {
    defaultAccountId?: string;
    autoCreateMissing?: boolean;
    selectedEventIds?: ReadonlySet<string>;
  } = {},
): Promise<{
  summary: ConnectorImportSummary;
  accounts: Account[];
  categories: Category[];
  rawEvents: RawEvent[];
  transactions: Transaction[];
}> {
  const autoCreate = options.autoCreateMissing ?? true;
  const createdAccountNames: string[] = [];
  const createdCategoryNames: string[] = [];
  let workingAccounts = [...snapshot.accounts];
  let workingCategories = [...snapshot.categories];

  if (autoCreate) {
    const missingAccounts = filterMissingSuggestedAccounts(
      result.suggestedAccounts,
      workingAccounts,
    );
    for (const acc of missingAccounts) {
      const saved = await persistAccountRecord(
        database,
        {
          accounts: workingAccounts,
          accountCategoriesById: snapshot.accountCategoriesById,
          sortedAccountCategories: snapshot.sortedAccountCategories,
        },
        {
          name: acc.name,
          categoryId: acc.categoryId,
          initialBalance: 0,
          icon: acc.icon,
        },
      );
      workingAccounts = saved.accounts;
      createdAccountNames.push(saved.record.name);
    }

    const missingCategories = filterMissingSuggestedCategories(
      result.suggestedCategories,
      workingCategories,
    );
    for (const cat of missingCategories) {
      const saved = await persistCategoryRecord(database, workingCategories, {
        name: cat.name,
        kind: cat.kind,
        color: cat.color ?? "#90a4ae",
        icon: cat.icon ?? "category",
      });
      workingCategories = saved.categories;
      createdCategoryNames.push(saved.record.name);
    }
  }

  const accountByName = new Map(
    workingAccounts.map((a) => [a.name.trim().toLowerCase(), a.id]),
  );

  const targetEvents = (
    options.selectedEventIds
      ? result.events.filter((ev) => options.selectedEventIds?.has(ev.id))
      : result.events
  ).map((ev) => {
    const cloned = clonePlainValue(ev);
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

  const committed = await commitRawEventsToDatabase(
    database,
    {
      accounts: workingAccounts,
      accountCategories: snapshot.accountCategories,
      categories: workingCategories,
      rawEvents: snapshot.rawEvents,
      transactions: snapshot.transactions,
    },
    targetEvents,
    { defaultAccountId: options.defaultAccountId },
  );

  return {
    summary: {
      connectorId: result.connectorId,
      extractedCount: targetEvents.length,
      acceptedRawCount: committed.preview.acceptedRawEvents.length,
      createdTransactionCount: committed.preview.transactionsToCreate.length,
      updatedTransactionCount: committed.preview.transactionsToUpdate.length,
      duplicateSkippedCount: committed.preview.skippedAlreadyImportedCount,
      discardedCount: result.discarded.length,
      createdAccountNames,
      createdCategoryNames,
      warnings: [...result.warnings],
    },
    accounts: workingAccounts,
    categories: workingCategories,
    rawEvents: committed.rawEvents,
    transactions: committed.transactions,
  };
}
