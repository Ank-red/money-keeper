import "aquarim/styles.css";
import "@fontsource-variable/noto-sans-jp";
import "@fontsource/monaspace-neon";
import "./app.css";
import { mount } from "svelte";
import App from "./App.svelte";
import { registerMoneyKeeperIcons } from "./core/moneyKeeperIcons.ts";

registerMoneyKeeperIcons();

// GitHub Pages の 404.html フォールバックからリダイレクトされた SPA パスを復元
try {
  const spaRedirect = sessionStorage.getItem("mk:spa-redirect");
  if (spaRedirect) {
    sessionStorage.removeItem("mk:spa-redirect");
    if (spaRedirect.startsWith("/")) {
      window.history.replaceState(null, "", spaRedirect);
    }
  }
} catch {
  // sessionStorage 利用不可環境では無視する
}

const app = mount(App, {
  target: document.body,
});

export default app;
