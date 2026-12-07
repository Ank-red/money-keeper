import { mount } from "svelte";
import "beercss";
import "material-dynamic-colors";
import "./style.scss";
import App from "./App.svelte";
import { userTheme } from "./components/theme";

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
  target: document.getElementById("app")!,
});

// テーマカラー：初期値またはローカルストレージからセット
document.addEventListener("DOMContentLoaded", () => {
  userTheme(localStorage.getItem("userThemeColor") ?? undefined);
});

export default app;
