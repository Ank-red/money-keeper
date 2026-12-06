import { writable } from "svelte/store";

export interface Account {
  id: string;
  name: string;
}

// 初期口座データ（仮）
const initialAccounts: Account[] = [
  { id: crypto.randomUUID(), name: "現金" },
  { id: crypto.randomUUID(), name: "銀行A" },
  { id: crypto.randomUUID(), name: "PayPay" },
  { id: crypto.randomUUID(), name: "クレジットカード" },
];

// 口座情報を管理するwritableストア
export const accounts = writable<Account[]>(initialAccounts);

// 将来的には、口座の追加・削除・編集機能もここに追加できます
