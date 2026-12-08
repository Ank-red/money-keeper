import { describe, expect, test } from "bun:test";
import { csvImporter, parseCsvRows } from "../src/core/importers/csvImporter";
import {
  emailImporter,
  extractTextFromHtmlSafely,
} from "../src/core/importers/emailImporter";

const NOW = "2026-12-07T10:00:00.000Z";

describe("csvImporter: CSV パースとプリセット", () => {
  test("クォート内カンマ・改行・エスケープを正しくパースする", () => {
    const csv = [
      '"日付","内容","金額"',
      '"2026/12/01","カフェ ""特別""\nブレンド","-650"',
      '"2026/12/02","スーパー, 本店","-1,850"',
    ].join("\n");

    const rows = parseCsvRows(csv);
    expect(rows.length).toBe(3);
    expect(rows[1]?.[1]).toBe('カフェ "特別"\nブレンド');
    expect(rows[2]?.[2]).toBe("-1,850");
  });

  test("汎用 CSV・楽天カード・銀行明細プリセットから共通 RawEvent を生成する", () => {
    const rakutenCsv = [
      "利用日,利用店名・商品名,利用者,支払方法,利用金額,支払手数料,支払総額",
      '2026/12/03,"Amazon.co.jp",本人,1回払い,"3,480",0,"3,480"',
    ].join("\n");

    const rakutenRes = csvImporter.parse(rakutenCsv, {
      presetId: "rakuten_card",
      accountId: "acc-credit",
      now: NOW,
    });
    expect(rakutenRes.events.length).toBe(1);
    expect(rakutenRes.events[0]?.occurredDate).toBe("2026-12-03");
    expect(rakutenRes.events[0]?.amount).toBe(-3480);
    expect(rakutenRes.events[0]?.payee).toBe("Amazon.co.jp");
    expect(rakutenRes.events[0]?.accountId).toBe("acc-credit");

    const bankCsv = [
      "日付,摘要,摘要内容,お支払い金額,お預り金額",
      "2026-12-05,振込,給与振込,,280000",
      "2026-12-06,ATM出金,生活費,20000,",
    ].join("\n");

    const bankRes = csvImporter.parse(bankCsv, {
      presetId: "mufg_bank",
      accountId: "acc-bank-main",
      now: NOW,
    });
    expect(bankRes.events.length).toBe(2);
    expect(bankRes.events[0]?.amount).toBe(280_000);
    expect(bankRes.events[1]?.amount).toBe(-20_000);
  });

  test("UTF-8 BOM 付きバイト列から正しくデコードして取り込める", () => {
    const csvText = "日付,金額,内容\n2026/12/07,-980,ドラッグストア\n";
    const utf8Bytes = new TextEncoder().encode(csvText);
    const bomBytes = new Uint8Array(3 + utf8Bytes.length);
    bomBytes.set([0xef, 0xbb, 0xbf], 0);
    bomBytes.set(utf8Bytes, 3);

    const res = csvImporter.parse(bomBytes, {
      presetId: "generic",
      encoding: "auto",
      accountId: "acc-cash",
      now: NOW,
    });
    expect(res.events.length).toBe(1);
    expect(res.events[0]?.amount).toBe(-980);
    expect(res.events[0]?.payee).toBe("ドラッグストア");
  });

  test("[MK-05] 汎用 CSV ヘッダ自動検出でカテゴリ列から categoryHint を抽出できる", () => {
    const csv = [
      "日付,金額,内容,カテゴリ",
      "2026-12-07,-1200,定食屋,食費",
      "2026-12-08,280000,勤務先,給与",
    ].join("\n");
    const res = csvImporter.parse(csv, {
      presetId: "generic",
      accountId: "acc-cash",
      now: NOW,
    });
    expect(res.events.length).toBe(2);
    expect(res.events[0]?.payload.categoryHint).toBe("食費");
    expect(res.events[1]?.payload.categoryHint).toBe("給与");
  });
});

describe("emailImporter: HTML 非実行テキスト抽出と非決済メール自動破棄", () => {
  test("HTML 内の script / style / イベント属性を実行せず安全にテキストだけ抽出する", () => {
    const maliciousHtml = `
      <html>
        <head><style>.hide{display:none}</style><script>window.pwned=true;alert(1)</script></head>
        <body onload="steal()">
          <p>ご利用日時: 2026/12/04 12:30</p>
          <p>ご利用先: 広島コーヒー</p>
          <p>ご利用金額: 1,280円</p>
          <img src="x" onerror="alert(2)">
        </body>
      </html>
    `;
    const extracted = extractTextFromHtmlSafely(maliciousHtml);
    expect(extracted).not.toContain("window.pwned");
    expect(extracted).not.toContain("alert(");
    expect(extracted).not.toContain("steal()");
    expect(extracted).toContain("広島コーヒー");
    expect(extracted).toContain("1,280円");
  });

  test("[MK-17] 未閉じ <style> / <script> タグや未閉じコメントも中身ごと安全に除去する", () => {
    const unclosedStyle =
      "<p>ご利用先: コーヒー店</p><p>ご利用金額: 500円</p><style>body { color: red; } .leak { content: '99999円'; }";
    const extractedStyle = extractTextFromHtmlSafely(unclosedStyle);
    expect(extractedStyle).toContain("コーヒー店");
    expect(extractedStyle).toContain("500円");
    expect(extractedStyle).not.toContain("color: red");
    expect(extractedStyle).not.toContain("99999");

    const unclosedScript =
      "<div>ご利用金額: 800円</div><script>alert('xss'); const amount = 50000;";
    const extractedScript = extractTextFromHtmlSafely(unclosedScript);
    expect(extractedScript).toContain("800円");
    expect(extractedScript).not.toContain("alert");
    expect(extractedScript).not.toContain("50000");

    const unclosedComment = "<div>明細テキスト</div><!-- hidden 12345";
    expect(extractTextFromHtmlSafely(unclosedComment)).toBe("明細テキスト");
  });

  test(".eml の Base64 HTML 明細メールを安全に解析して RawEvent を生成する", () => {
    const htmlBody =
      "<div>ご利用日: 2026/12/05</div><div>ご利用先: ローソン広島店</div><div>ご利用金額: ¥640</div>";
    const base64Body = btoa(
      Array.from(new TextEncoder().encode(htmlBody), (b) =>
        String.fromCharCode(b),
      ).join(""),
    );
    const eml = [
      "From: Card Notice <card@example.com>",
      "Subject: =?UTF-8?B?44Kr44O844OJ5Yip55So44Gu44GU5qGI5YaF?=",
      "Date: Sat, 05 Dec 2026 10:15:00 +0900",
      "Message-ID: <msg-20261205-001@example.com>",
      "MIME-Version: 1.0",
      'Content-Type: multipart/alternative; boundary="b123"',
      "",
      "--b123",
      "Content-Type: text/html; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      base64Body,
      "--b123--",
    ].join("\r\n");

    const result = emailImporter.parse(eml, {
      accountId: "acc-credit",
      now: NOW,
    });
    expect(result.discarded.length).toBe(0);
    expect(result.events.length).toBe(1);
    expect(result.events[0]?.occurredDate).toBe("2026-12-05");
    expect(result.events[0]?.amount).toBe(-640);
    expect(result.events[0]?.payee).toBe("ローソン広島店");
    expect(result.events[0]?.externalId).toBe(
      "email:<msg-20261205-001@example.com>",
    );
  });

  test("OTP・セキュリティ警告・メルマガ・非決済メールを自動破棄する", () => {
    const otpMail = [
      "Subject: 【重要】認証コードのお知らせ",
      "",
      "ワンタイムパスワードは 482910 です。10分以内に入力してください。",
    ].join("\n");

    const securityMail = [
      "Subject: 不審なログインを検知しました",
      "",
      "新しい端末からのログイン通知です。心当たりがない場合はパスワードを変更してください。",
    ].join("\n");

    const newsletterMail = [
      "Subject: 【メルマガ】冬のタイムセール！最大5,000円相当ポイント山分け",
      "",
      "今すぐエントリーしてクーポンをゲット！配信停止はこちらから。",
    ].join("\n");

    const billingMail = [
      "Subject: クレジットカードご利用速報",
      "",
      "ご利用日: 2026/12/06",
      "ご利用先: 書店",
      "ご利用金額: 1,980円",
    ].join("\n");

    const refundMail = [
      "Subject: 返金完了のお知らせ",
      "",
      "利用日: 2026/12/07",
      "ご利用先: ネットストア",
      "ご返金金額: 合計金額 2,200円",
    ].join("\n");

    const res = emailImporter.parse(
      [otpMail, securityMail, newsletterMail, billingMail, refundMail],
      { accountId: "acc-credit", now: NOW },
    );

    expect(res.discarded.length).toBe(3);
    expect(res.events.length).toBe(2);
    expect(res.events[0]?.amount).toBe(-1980);
    expect(res.events[1]?.amount).toBe(2200);
  });
});
