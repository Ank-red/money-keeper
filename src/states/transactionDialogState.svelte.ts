/**
 * 取引追加・編集・削除ダイアログの状態管理（Svelte 5 Runes）
 *
 * 全画面共通のグローバルダイアログ（`#dialog-transaction`）の開閉、
 * 新規登録・既存編集・削除確認、インラインバリデーションを一元管理する。
 */

import type {
  Account,
  Category,
  Transaction,
  TransactionType,
} from "../core/types";
import { UNLINKED_ACCOUNT_FILTER_VALUE } from "../core/types";
import { ledgerState } from "./ledgerState.svelte";

/** ダイアログ要素の固定 ID */
export const TRANSACTION_DIALOG_ID = "dialog-transaction";

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** 今日の日付をローカルタイムゾーンで `YYYY-MM-DD` 形式で取得する */
function getTodayIsoDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 取引追加・編集ダイアログのリアクティブ状態クラス */
export class TransactionModalState {
  editingTransactionId = $state<string | null>(null);
  confirmingDelete = $state<boolean>(false);
  isOpen = $state<boolean>(false);

  type = $state<TransactionType>("expense");
  date = $state<string>(getTodayIsoDate());
  amountInput = $state<string>("");
  accountId = $state<string>("");
  toAccountId = $state<string>("");
  categoryId = $state<string>("");
  payee = $state<string>("");
  description = $state<string>("");
  validationError = $state<string | null>(null);
  isSubmitting = $state<boolean>(false);

  /** 既存取引の編集モードかどうか */
  readonly isEditing = $derived<boolean>(this.editingTransactionId !== null);

  /** 主口座の選択肢（編集中に参照しているアーカイブ済み口座も含める） */
  readonly availableAccounts = $derived.by<Account[]>(() => {
    const active = ledgerState.activeAccounts;
    if (
      !this.accountId ||
      this.accountId === UNLINKED_ACCOUNT_FILTER_VALUE ||
      active.some((a) => a.id === this.accountId)
    ) {
      return active;
    }
    const referenced = ledgerState.accountsById.get(this.accountId);
    return referenced ? [...active, referenced] : active;
  });

  /** 振替先口座の選択肢（編集中に参照しているアーカイブ済み口座も含める） */
  readonly availableToAccounts = $derived.by<Account[]>(() => {
    const active = ledgerState.activeAccounts;
    if (
      !this.toAccountId ||
      this.toAccountId === UNLINKED_ACCOUNT_FILTER_VALUE ||
      active.some((a) => a.id === this.toAccountId)
    ) {
      return active;
    }
    const referenced = ledgerState.accountsById.get(this.toAccountId);
    return referenced ? [...active, referenced] : active;
  });

  /** 選択中の取引種別に応じた利用可能カテゴリ一覧（編集中のアーカイブ済みカテゴリも含める） */
  readonly availableCategories = $derived.by<Category[]>(() => {
    if (this.type === "transfer") {
      return [];
    }
    const base =
      this.type === "income"
        ? ledgerState.incomeCategories
        : ledgerState.expenseCategories;
    if (!this.categoryId || base.some((c) => c.id === this.categoryId)) {
      return base;
    }
    const referenced = ledgerState.categories.find(
      (c) => c.id === this.categoryId && c.kind === this.type,
    );
    return referenced ? [...base, referenced] : base;
  });

  /** 口座間振替モードかどうか */
  readonly isTransfer = $derived<boolean>(this.type === "transfer");

  /** 取引種別を切り替える */
  setType(nextType: TransactionType): void {
    if (this.type === nextType) {
      return;
    }
    this.type = nextType;
    this.validationError = null;
    this.syncSelectionsForMode(this.isEditing);
  }

  /**
   * 取引新規作成ダイアログを開く
   */
  open(initialType: TransactionType = "expense"): void {
    this.editingTransactionId = null;
    this.confirmingDelete = false;
    this.type = initialType;
    this.date = getTodayIsoDate();
    this.amountInput = "";
    this.accountId = "";
    this.toAccountId = "";
    this.categoryId = "";
    this.payee = "";
    this.description = "";
    this.validationError = null;
    this.syncSelectionsForMode(false);
    this.isOpen = true;

    if (!isTransactionDialogElementOpen()) {
      toggleTransactionBeerDialog();
    }
  }

  /**
   * 既存取引を編集モードで開く
   *
   * アーカイブ済み口座および未分類カテゴリ（`categoryId === undefined`）を
   * 先頭口座・先頭カテゴリへ勝手に上書きせずそのまま維持する。
   */
  openEdit(tx: Transaction): void {
    this.editingTransactionId = tx.id;
    this.confirmingDelete = false;
    this.type = tx.type;
    this.date = tx.date;
    this.amountInput = String(Math.abs(tx.amount));
    this.accountId =
      tx.accountId === null ? UNLINKED_ACCOUNT_FILTER_VALUE : tx.accountId;
    this.toAccountId =
      tx.toAccountId === null
        ? UNLINKED_ACCOUNT_FILTER_VALUE
        : (tx.toAccountId ?? "");
    this.categoryId = tx.categoryId ?? "";
    this.payee = tx.payee;
    this.description = tx.description;
    this.validationError = null;
    this.syncSelectionsForMode(true);
    this.isOpen = true;

    if (!isTransactionDialogElementOpen()) {
      toggleTransactionBeerDialog();
    }
  }

  /**
   * 取引追加・編集ダイアログを閉じる
   */
  close(): void {
    this.validationError = null;
    this.confirmingDelete = false;
    this.isOpen = false;
    if (isTransactionDialogElementOpen()) {
      toggleTransactionBeerDialog();
    }
  }

  /**
   * 入力内容を検証し、問題なければ Dexie へ取引を新規登録または更新してダイアログを閉じる
   */
  async submit(): Promise<boolean> {
    if (this.isSubmitting) {
      return false;
    }
    this.validationError = null;

    if (!ISO_DATE_PATTERN.test(this.date)) {
      this.validationError = "日付を正しく入力してください。";
      return false;
    }

    const parsedAmount = Number(this.amountInput);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      this.validationError = "金額は 0 より大きい数値で入力してください。";
      return false;
    }

    const resolvedAccountId: string | null =
      this.accountId === UNLINKED_ACCOUNT_FILTER_VALUE ? null : this.accountId;
    const resolvedToAccountId = resolveDialogToAccountId(
      this.isTransfer,
      this.toAccountId,
    );

    const accountSelectionError = validateDialogAccountSelection({
      isTransfer: this.isTransfer,
      accountId: this.accountId,
      toAccountId: this.toAccountId,
      resolvedAccountId,
      resolvedToAccountId,
    });
    if (accountSelectionError) {
      this.validationError = accountSelectionError;
      return false;
    }

    this.isSubmitting = true;
    try {
      const payload = {
        date: this.date,
        type: this.type,
        amount: Math.round(parsedAmount),
        accountId: resolvedAccountId,
        toAccountId: resolvedToAccountId,
        categoryId: this.isTransfer ? undefined : this.categoryId || undefined,
        payee: this.payee,
        description: this.description,
      };

      if (this.editingTransactionId) {
        await ledgerState.updateTransaction(this.editingTransactionId, payload);
      } else {
        await ledgerState.addManualTransaction(payload);
      }

      this.editingTransactionId = null;
      this.amountInput = "";
      this.payee = "";
      this.description = "";
      this.date = getTodayIsoDate();
      this.close();
      return true;
    } catch (err) {
      this.validationError =
        err instanceof Error ? err.message : "取引の保存に失敗しました。";
      return false;
    } finally {
      this.isSubmitting = false;
    }
  }

  /** 削除確認インラインステップを開始する */
  requestDelete(): void {
    if (!this.editingTransactionId) {
      return;
    }
    this.confirmingDelete = true;
  }

  /** 削除確認をキャンセルする */
  cancelDelete(): void {
    this.confirmingDelete = false;
  }

  /** 編集中の取引を削除してダイアログを閉じる */
  async confirmDelete(): Promise<void> {
    if (!this.editingTransactionId || this.isSubmitting) {
      return;
    }
    this.isSubmitting = true;
    try {
      await ledgerState.deleteTransaction(this.editingTransactionId);
      this.editingTransactionId = null;
      this.confirmingDelete = false;
      this.close();
    } catch (err) {
      this.validationError =
        err instanceof Error ? err.message : "取引の削除に失敗しました。";
    } finally {
      this.isSubmitting = false;
    }
  }

  /**
   * 選択中の口座・カテゴリをモード（新規 vs 編集）に応じて整合させる
   *
   * - 編集モードではアーカイブ済み口座や未分類（`""`）を上書きせず維持する。
   * - 新規作成モードでは有効口座・有効カテゴリの先頭を初期選択する。
   */
  private syncSelectionsForMode(preserveExistingValues: boolean): void {
    const activeAccounts = ledgerState.activeAccounts;
    const allAccounts = ledgerState.accounts;
    const isUnlinkedAccount = this.accountId === UNLINKED_ACCOUNT_FILTER_VALUE;
    const hasAccount =
      isUnlinkedAccount ||
      (preserveExistingValues
        ? allAccounts.some((account) => account.id === this.accountId)
        : activeAccounts.some((account) => account.id === this.accountId));

    if (!hasAccount && activeAccounts.length > 0) {
      this.accountId = activeAccounts[0].id;
    }

    if (this.type === "transfer") {
      this.categoryId = "";
      const isUnlinkedTo = this.toAccountId === UNLINKED_ACCOUNT_FILTER_VALUE;
      const hasToAccount =
        isUnlinkedTo ||
        (preserveExistingValues
          ? allAccounts.some((account) => account.id === this.toAccountId)
          : activeAccounts.some((account) => account.id === this.toAccountId));
      if (
        !this.toAccountId ||
        (!isUnlinkedTo && this.toAccountId === this.accountId) ||
        !hasToAccount
      ) {
        const alternative = activeAccounts.find(
          (account) => account.id !== this.accountId,
        );
        this.toAccountId = alternative?.id ?? "";
      }
      return;
    }

    const activeCategories =
      this.type === "income"
        ? ledgerState.incomeCategories
        : ledgerState.expenseCategories;

    if (preserveExistingValues) {
      // 未分類（""）はそのまま維持し、既存カテゴリが別区分（収入↔支出切替等）だった場合のみ未分類へ戻す
      if (this.categoryId) {
        const matched = ledgerState.categories.find(
          (c) => c.id === this.categoryId && c.kind === this.type,
        );
        if (!matched) {
          this.categoryId = "";
        }
      }
      return;
    }

    if (
      activeCategories.length > 0 &&
      !activeCategories.some((category) => category.id === this.categoryId)
    ) {
      this.categoryId = activeCategories[0].id;
    }
  }
}

function resolveDialogToAccountId(
  isTransfer: boolean,
  toAccountId: string,
): string | null | undefined {
  if (!isTransfer) {
    return undefined;
  }
  if (toAccountId === UNLINKED_ACCOUNT_FILTER_VALUE) {
    return null;
  }
  return toAccountId || undefined;
}

function validateDialogAccountSelection(params: {
  isTransfer: boolean;
  accountId: string;
  toAccountId: string;
  resolvedAccountId: string | null;
  resolvedToAccountId: string | null | undefined;
}): string | null {
  if (!params.accountId) {
    return params.isTransfer
      ? "振替元の口座を選択してください。"
      : "口座を選択してください。";
  }
  if (!params.isTransfer) {
    return null;
  }
  if (!params.toAccountId) {
    return "振替先の口座を選択してください。";
  }
  if (
    params.resolvedAccountId !== null &&
    params.resolvedToAccountId !== null &&
    params.resolvedToAccountId === params.resolvedAccountId
  ) {
    return "振替元と振替先には異なる口座を選択してください。";
  }
  return null;
}

function isTransactionDialogElementOpen(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  const element = document.getElementById(TRANSACTION_DIALOG_ID);
  if (!element) {
    return false;
  }
  return (
    element.classList.contains("active") ||
    (element instanceof HTMLDialogElement && element.open)
  );
}

function toggleTransactionBeerDialog(): void {
  if (typeof ui === "function") {
    void ui(`#${TRANSACTION_DIALOG_ID}`);
  }
}

/** アプリ全体で共有する取引追加・編集ダイアログ状態インスタンス */
export const transactionModal = new TransactionModalState();
