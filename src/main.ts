import { mount } from "svelte";
import "beercss";
import "material-dynamic-colors";
import "@ankred/toolkit-ui/styles.css";
import "@fontsource-variable/noto-sans-jp";
import "./app.css";
import App from "./App.svelte";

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

// BeerCSS のレイアウト規則（body 直下の nav / header / main）に合わせて body へ直接マウントする
const app = mount(App, {
  target: document.body,
});

export default app;
