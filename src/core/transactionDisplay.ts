/**
 * 取引一覧・タイムライン表示用の純粋フォーマットおよび経由口座表示整形モジュール
 */

import { filterViaAccountsForDisplay } from "./reconcilerMatching.ts";
import type { Transaction } from "./types.ts";

/** 名寄せ種別ごとのバッジ表示文言 */
export const RECONCILIATION_BADGE: Record<string, string> = {
  transfer_chain: "振替・連鎖統合",
  duplicate: "重複名寄せ",
  manual: "手動統合",
};

/** メモが空欄または内容（payee）と同一文字列の場合は二重表記を防ぐ */
export function getVisibleDescription(tx: Transaction): string {
  const desc = tx.description.trim();
  if (!desc || desc === tx.payee.trim()) {
    return "";
  }
  return desc;
}

const TX_AMOUNT_PREFIX_MAP = {
  expense: "-",
  income: "+",
  transfer: "⇄ ",
} as const;

/** 取引種別に応じた符号付き金額文字列を返す */
export function formatTransactionAmount(tx: Transaction): string {
  const prefix = TX_AMOUNT_PREFIX_MAP[tx.type];
  return `${prefix}¥${tx.amount.toLocaleString()}`;
}

/** 取引の口座表示ラベルを組み立てる */
export function formatTransactionAccountLabel(
  tx: Transaction,
  getAccountName: (accountId?: string | null) => string,
): string {
  const fromName = getAccountName(tx.accountId);
  if (tx.type === "transfer") {
    if (tx.toAccountId !== undefined) {
      return `${fromName} → ${getAccountName(tx.toAccountId)}`;
    }
    return `${fromName}（片側振替）`;
  }
  return fromName;
}

/** 主口座（および振替先口座）と同名の経由口座を除外して表示用配列を返す */
export function getVisibleViaAccounts(
  tx: Transaction,
  getAccountName: (accountId?: string | null) => string,
): string[] {
  const primaryName = getAccountName(tx.accountId);
  const filtered = filterViaAccountsForDisplay(
    primaryName,
    tx.reconciliationMeta?.viaAccounts,
  );
  if (tx.type === "transfer" && tx.toAccountId !== undefined) {
    const toName = getAccountName(tx.toAccountId);
    return filtered.filter((name) => name !== toName);
  }
  return filtered;
}
