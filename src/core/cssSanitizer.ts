/**
 * カスタム CSS サニタイザ
 *
 * 実装本体は `@ankred/toolkit-dev/sanitizeCss` へ統合済み。
 * 既存呼び出し元・テスト互換の `CssSanitizeResult` 形式でラップして再公開する。
 */

import {
  inspectCustomCss,
  MAX_CUSTOM_CSS_LENGTH,
} from "@ankred/toolkit-dev/sanitizeCss";

/** サニタイズ処理の結果 */
export interface CssSanitizeResult {
  /** 無害化後の安全な CSS 文字列 */
  css: string;
  /** 危険パターンを除去した回数 */
  removedCount: number;
  /** ユーザー通知用の警告メッセージ一覧 */
  warnings: string[];
}

/**
 * ユーザー入力またはバックアップ復元された CSS から危険構文を除去して返す
 */
export function sanitizeCustomCss(rawCss: string): CssSanitizeResult {
  const report = inspectCustomCss(rawCss, {
    maxLength: MAX_CUSTOM_CSS_LENGTH,
    allowHttpsUrls: false,
    allowSafeDataImages: true,
  });
  const warnings = [...report.blockedReasons];
  if (report.truncated) {
    warnings.push(
      `カスタム CSS が最大長（${MAX_CUSTOM_CSS_LENGTH.toLocaleString()} 文字）を超えたため切り詰められました。`,
    );
  }
  return {
    css: report.css,
    removedCount: report.blockedReasons.length + (report.truncated ? 1 : 0),
    warnings,
  };
}
