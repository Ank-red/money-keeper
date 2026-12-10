/**
 * File System Access API によるローカル CSV フォルダ同期モジュール
 *
 * `'showDirectoryPicker' in window` 対応環境（デスクトップ Chromium 等）で
 * `FileSystemDirectoryHandle` を専用 IndexedDB ストアに保持し、
 * 指定フォルダ内の CSV ファイルをワンクリックで走査・読み込みする。
 * 非対応ブラウザでは安全に `false` を返し、通常のファイル選択へフォールバックする。
 */

import { MAX_IMPORT_FILE_BYTES, validateImportFileSize } from "../backup";

const HANDLE_DB_NAME = "MoneyKeeperConnectorHandlesDB";
const HANDLE_STORE_NAME = "directoryHandles";
const HANDLE_DB_VERSION = 1;

/** フォルダ同期用の最小 FileSystemDirectoryHandle 互換型 */
export interface SyncDirectoryHandle {
  readonly name: string;
  readonly kind: "directory";
  queryPermission?: (descriptor?: {
    mode?: "read" | "readwrite";
  }) => Promise<"granted" | "denied" | "prompt">;
  requestPermission?: (descriptor?: {
    mode?: "read" | "readwrite";
  }) => Promise<"granted" | "denied" | "prompt">;
  entries?: () => AsyncIterableIterator<
    [
      string,
      {
        kind: "file" | "directory";
        name: string;
        getFile?: () => Promise<File>;
      },
    ]
  >;
}

interface DirectoryPickerWindow {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: "read" | "readwrite";
  }) => Promise<SyncDirectoryHandle>;
}

/** フォルダ走査で読み込んだ CSV ファイル */
export interface ScannedCsvFile {
  fileName: string;
  lastModified: number;
  size: number;
  buffer: ArrayBuffer;
}

/** 現在のブラウザが File System Access API のフォルダ選択に対応しているかを判定する */
export function isFolderSyncSupported(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  return "showDirectoryPicker" in window && typeof indexedDB !== "undefined";
}

function openHandleDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(HANDLE_DB_NAME, HANDLE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(HANDLE_STORE_NAME)) {
        db.createObjectStore(HANDLE_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(
        request.error ??
          new Error("フォルダ連携用データベースを開けませんでした。"),
      );
  });
}

/** 指定キーで `FileSystemDirectoryHandle` を IndexedDB に永続化する */
export async function saveDirectoryHandle(
  key: string,
  handle: SyncDirectoryHandle,
): Promise<void> {
  const db = await openHandleDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
      tx.objectStore(HANDLE_STORE_NAME).put(handle, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error("フォルダ参照の保存に失敗しました。"));
    });
  } finally {
    db.close();
  }
}

/** 指定キーに保存された `FileSystemDirectoryHandle` を取得する */
export async function loadDirectoryHandle(
  key: string,
): Promise<SyncDirectoryHandle | null> {
  if (typeof indexedDB === "undefined") {
    return null;
  }
  const db = await openHandleDatabase();
  try {
    return await new Promise<SyncDirectoryHandle | null>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readonly");
      const req = tx.objectStore(HANDLE_STORE_NAME).get(key);
      req.onsuccess = () =>
        resolve((req.result as SyncDirectoryHandle | undefined) ?? null);
      req.onerror = () =>
        reject(
          req.error ?? new Error("フォルダ参照の読み込みに失敗しました。"),
        );
    });
  } finally {
    db.close();
  }
}

/** 保存済みの `FileSystemDirectoryHandle` を削除する */
export async function clearDirectoryHandle(key: string): Promise<void> {
  if (typeof indexedDB === "undefined") {
    return;
  }
  const db = await openHandleDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
      tx.objectStore(HANDLE_STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error("フォルダ参照の削除に失敗しました。"));
    });
  } finally {
    db.close();
  }
}

/**
 * ユーザーに CSV 同期用フォルダを選択させ、IndexedDB へ保存する
 */
export async function pickAndSaveSyncDirectory(
  key: string = "moneyforward-csv",
): Promise<SyncDirectoryHandle> {
  if (!isFolderSyncSupported()) {
    throw new Error("お使いのブラウザはフォルダ直接同期に対応していません。");
  }
  const picker = (window as Window & DirectoryPickerWindow).showDirectoryPicker;
  if (typeof picker !== "function") {
    throw new Error("フォルダ選択ダイアログを起動できませんでした。");
  }
  const handle = await picker({ id: key, mode: "read" });
  await saveDirectoryHandle(key, handle);
  return handle;
}

/**
 * 保持しているフォルダハンドルに対する読み取り権限を確認・要求する
 */
export async function ensureDirectoryReadPermission(
  handle: SyncDirectoryHandle,
): Promise<boolean> {
  const opts = { mode: "read" as const };
  if (typeof handle.queryPermission === "function") {
    const state = await handle.queryPermission(opts);
    if (state === "granted") {
      return true;
    }
  }
  if (typeof handle.requestPermission === "function") {
    const state = await handle.requestPermission(opts);
    return state === "granted";
  }
  return true;
}

/**
 * 指定フォルダ直下の `.csv` ファイルを走査して `ArrayBuffer` 一覧として読み込む
 */
export async function scanDirectoryCsvFiles(
  handle: SyncDirectoryHandle,
): Promise<{ files: ScannedCsvFile[]; warnings: string[] }> {
  const granted = await ensureDirectoryReadPermission(handle);
  if (!granted) {
    throw new Error(
      "フォルダの読み取り権限が許可されませんでした。ブラウザの権限ダイアログで許可してください。",
    );
  }
  if (typeof handle.entries !== "function") {
    throw new Error(
      "このブラウザではフォルダ内ファイル一覧の走査に対応していません。",
    );
  }

  const files: ScannedCsvFile[] = [];
  const warnings: string[] = [];
  let totalBytes = 0;

  for await (const [, entry] of handle.entries()) {
    if (entry.kind !== "file" || typeof entry.getFile !== "function") {
      continue;
    }
    if (!entry.name.toLowerCase().endsWith(".csv")) {
      continue;
    }
    const file = await entry.getFile();
    const sizeErr = validateImportFileSize(file.size, MAX_IMPORT_FILE_BYTES);
    if (sizeErr) {
      warnings.push(`${file.name}: ${sizeErr}`);
      continue;
    }
    totalBytes += file.size;
    const totalErr = validateImportFileSize(totalBytes, MAX_IMPORT_FILE_BYTES);
    if (totalErr) {
      warnings.push(
        `フォルダ内 CSV の合計サイズが上限を超えたため ${file.name} 以降をスキップしました。`,
      );
      break;
    }
    const buffer = await file.arrayBuffer();
    files.push({
      fileName: file.name,
      lastModified: file.lastModified,
      size: file.size,
      buffer,
    });
  }

  files.sort((a, b) => a.fileName.localeCompare(b.fileName));
  return { files, warnings };
}
