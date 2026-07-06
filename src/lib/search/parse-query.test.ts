import { describe, it, expect } from "vitest";
import { parseSearchQuery, escapeLikePattern } from "./parse-query";

describe("parseSearchQuery", () => {
  it("スペース区切りをAND条件として分解する", () => {
    expect(parseSearchQuery("Java 大阪")).toEqual({
      include: ["Java", "大阪"],
      exclude: [],
    });
  });

  it("全角スペースも区切りとして扱う", () => {
    expect(parseSearchQuery("Java　大阪")).toEqual({
      include: ["Java", "大阪"],
      exclude: [],
    });
  });

  it("-プレフィックスをマイナス検索として扱う", () => {
    expect(parseSearchQuery("Java -メルマガ")).toEqual({
      include: ["Java"],
      exclude: ["メルマガ"],
    });
  });

  it("全角マイナス・全角ハイフンも除外記号として扱う", () => {
    expect(parseSearchQuery("Java −メルマガ －広告")).toEqual({
      include: ["Java"],
      exclude: ["メルマガ", "広告"],
    });
  });

  it("引用句をスペースを含む1語として扱う", () => {
    expect(parseSearchQuery('"上流 工程" Java')).toEqual({
      include: ["上流 工程", "Java"],
      exclude: [],
    });
  });

  it("引用句のマイナス検索を扱う", () => {
    expect(parseSearchQuery('-"配信 停止"')).toEqual({
      include: [],
      exclude: ["配信 停止"],
    });
  });

  it("単独の - や空文字は無視する", () => {
    expect(parseSearchQuery('- "" ')).toEqual({ include: [], exclude: [] });
  });

  it("語中のハイフンは除外記号として扱わない", () => {
    expect(parseSearchQuery("SUB-123")).toEqual({
      include: ["SUB-123"],
      exclude: [],
    });
  });

  it("空文字列は空の結果を返す", () => {
    expect(parseSearchQuery("")).toEqual({ include: [], exclude: [] });
  });
});

describe("escapeLikePattern", () => {
  it("% _ \\ をエスケープする", () => {
    expect(escapeLikePattern("100%_a\\b")).toBe("100\\%\\_a\\\\b");
  });

  it("通常の語はそのまま返す", () => {
    expect(escapeLikePattern("Java")).toBe("Java");
  });
});
