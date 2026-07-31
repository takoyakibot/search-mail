import { describe, it, expect } from "vitest";
import { lookupCompanyName } from "./company-match";

const MAPPINGS = [
  { domain: "example.co.jp", company_name: "株式会社Example" },
  { domain: "@hoge.jp", company_name: "ホゲ株式会社" },
];

describe("lookupCompanyName", () => {
  it("送信者アドレスのドメインでマッチする", () => {
    expect(lookupCompanyName("taro@example.co.jp", MAPPINGS)).toBe("株式会社Example");
  });

  it("表示名付きアドレス形式（Name <a@b>）からドメインを取り出す", () => {
    expect(lookupCompanyName('"田中 太郎" <tanaka@example.co.jp>', MAPPINGS)).toBe("株式会社Example");
  });

  it("サブドメインは親ドメインの定義にマッチする", () => {
    expect(lookupCompanyName("info@mail.example.co.jp", MAPPINGS)).toBe("株式会社Example");
  });

  it("@付きで登録されたドメインもマッチする", () => {
    expect(lookupCompanyName("a@hoge.jp", MAPPINGS)).toBe("ホゲ株式会社");
  });

  it("後方一致の誤マッチはしない（myexample.co.jp ≠ example.co.jp）", () => {
    expect(lookupCompanyName("a@myexample.co.jp", MAPPINGS)).toBeNull();
  });

  it("大文字小文字を無視する", () => {
    expect(lookupCompanyName("A@EXAMPLE.CO.JP", MAPPINGS)).toBe("株式会社Example");
  });

  it("マッチしなければ null", () => {
    expect(lookupCompanyName("a@unknown.jp", MAPPINGS)).toBeNull();
  });
});
