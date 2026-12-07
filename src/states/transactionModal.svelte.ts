/**
 * 取引追加・編集・削除ダイアログの状態管理（Svelte 5 Runes）
 *
 * 全画面共通のグローバルダイアログ（`#dialog-transaction`）の開閉、
 * 新規登録・既存編集・削除確認、インラインバリデーションを一元管理する。
 */

import type { Category, Transaction, TransactionType } from "../core/types";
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
class TransactionModalState {
  editingTransactionId = $state<string | null>(null);
  confirmingDelete = $state<boolean>(false);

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

  /** 選択中の取引種別に応じた利用可能カテゴリ一覧 */
  readonly availableCategories = $derived<Category[]>(
    this.type === "income"
      ? ledgerState.incomeCategories
      : this.type === "expense"
        ? ledgerState.expenseCategories
        : [],
  );

  /** 口座間振替モードかどうか */
  readonly isTransfer = $derived<boolean>(this.type === "transfer");

  /** 取引種別を切り替える */
  setType(nextType: TransactionType): void {
    if (this.type === nextType) {
      return;
    }
    this.type = nextType;
    this.validationError = null;
    this.syncDefaultSelections();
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
    this.payee = "";
    this.description = "";
    this.validationError = null;
    this.syncDefaultSelections();

    if (!this.isDialogElementOpen()) {
      this.toggleBeerDialog();
    }
  }

  /**
   * 既存取引を編集モードで開く
   */
  openEdit(tx: Transaction): void {
    this.editingTransactionId = tx.id;
    this.confirmingDelete = false;
    this.type = tx.type;
    this.date = tx.date;
    this.amountInput = String(Math.abs(tx.amount));
    this.accountId = tx.accountId;
    this.toAccountId = tx.toAccountId ?? "";
    this.categoryId = tx.categoryId ?? "";
    this.payee = tx.payee;
    this.description = tx.description;
    this.validationError = null;
    this.syncDefaultSelections();

    if (!this.isDialogElementOpen()) {
      this.toggleBeerDialog();
    }
  }

  /**
   * 取引追加・編集ダイアログを閉じる
   */
  close(): void {
    this.validationError = null;
    this.confirmingDelete = false;
    if (this.isDialogElementOpen()) {
      this.toggleBeerDialog();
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

    if (!this.accountId) {
      this.validationError = this.isTransfer
        ? "振替元の口座を選択してください。"
        : "口座を選択してください。";
      return false;
    }

    if (this.isTransfer) {
      if (!this.toAccountId) {
        this.validationError = "振替先の口座を選択してください。";
        return false;
      }
      if (this.toAccountId === this.accountId) {
        this.validationError =
          "振替元と振替先には異なる口座を選択してください。";
        return false;
      }
    }

    this.isSubmitting = true;
    try {
      const payload = {
        date: this.date,
        type: this.type,
        amount: Math.round(parsedAmount),
        accountId: this.accountId,
        toAccountId: this.isTransfer ? this.toAccountId : undefined,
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

  /** 選択中の口座・カテゴリが未設定または不整合な場合に既定値へ補完する */
  private syncDefaultSelections(): void {
    const accounts = ledgerState.activeAccounts;
    if (
      accounts.length > 0 &&
      !accounts.some((account) => account.id === this.accountId)
    ) {
      this.accountId = accounts[0].id;
    }

    if (this.type === "transfer") {
      this.categoryId = "";
      if (
        !this.toAccountId ||
        this.toAccountId === this.accountId ||
        !accounts.some((account) => account.id === this.toAccountId)
      ) {
        const alternative = accounts.find(
          (account) => account.id !== this.accountId,
        );
        this.toAccountId = alternative?.id ?? "";
      }
      return;
    }

    const categories =
      this.type === "income"
        ? ledgerState.incomeCategories
        : ledgerState.expenseCategories;
    if (
      categories.length > 0 &&
      !categories.some((category) => category.id === this.categoryId)
    ) {
      this.categoryId = categories[0].id;
    }
  }

  private isDialogElementOpen(): boolean {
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

  private toggleBeerDialog(): void {
    if (typeof ui === "function") {
      ui(`#${TRANSACTION_DIALOG_ID}`);
    }
  }
}

/** アプリ全体で共有する取引追加・編集ダイアログ状態インスタンス */
export const transactionModal = new TransactionModalState();
