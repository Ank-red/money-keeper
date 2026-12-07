import { mount } from "svelte";
import "beercss";
import "material-dynamic-colors";
import "./style.scss";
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

const appTarget = document.getElementById("app");
if (!appTarget) {
  throw new Error("アプリのマウント先要素 #app が見つかりません。");
}

const app = mount(App, {
  target: appTarget,
});

export default app;
