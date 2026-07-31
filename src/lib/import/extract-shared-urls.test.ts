import { describe, it, expect } from "vitest";
import { extractSharedUrls } from "./extract-shared-urls";

describe("extractSharedUrls", () => {
  it("Googleスプレッドシートの共有URLを抽出する", () => {
    const body = "スキルシートはこちらです。\nhttps://docs.google.com/spreadsheets/d/abc123/edit#gid=0\nよろしくお願いします。";
    expect(extractSharedUrls(body)).toEqual([
      "https://docs.google.com/spreadsheets/d/abc123/edit#gid=0",
    ]);
  });

  it("対象外のURLは抽出しない", () => {
    const body = "弊社HP: https://www.example.co.jp/company をご覧ください";
    expect(extractSharedUrls(body)).toEqual([]);
  });

  it("複数サービスのURLを抽出し重複を除く", () => {
    const body = [
      "https://drive.google.com/file/d/xyz/view",
      "https://gigafile.nu/abc-def",
      "https://drive.google.com/file/d/xyz/view",
      "https://sub.sharepoint.com/sites/doc",
    ].join("\n");
    expect(extractSharedUrls(body)).toEqual([
      "https://drive.google.com/file/d/xyz/view",
      "https://gigafile.nu/abc-def",
      "https://sub.sharepoint.com/sites/doc",
    ]);
  });

  it("行末の句読点や閉じ括弧を含めない", () => {
    const body = "資料（https://www.dropbox.com/s/abc/file.xlsx）です。";
    expect(extractSharedUrls(body)).toEqual([
      "https://www.dropbox.com/s/abc/file.xlsx",
    ]);
  });

  it("類似ドメイン（evil-dropbox.com.attacker.jp等）にはマッチしない", () => {
    const body = "https://dropbox.com.attacker.jp/s/abc";
    expect(extractSharedUrls(body)).toEqual([]);
  });
});
