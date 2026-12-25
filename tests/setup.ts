/** Bun テスト実行時の Svelte 5 Runes（*.svelte.ts）共通ローダー登録 */
import { registerSvelteRunesTestLoader } from "@ankred/toolkit-dev/testing";
import { compileModule } from "svelte/compiler";

registerSvelteRunesTestLoader(compileModule);
