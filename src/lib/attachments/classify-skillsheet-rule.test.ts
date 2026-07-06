import { describe, it, expect } from "vitest";
import { classifySkillsheetByRule, extractSkills } from "./classify-skillsheet-rule";

const SKILLSHEET_TEXT = `
氏名：山田 太郎
年齢：32歳
性別：男
最寄駅：大阪駅
稼働開始：2026年8月〜
経験年数：10年
自己PR：JavaとSpring Bootでの開発が得意です。AWSも3年。
`;

describe("classifySkillsheetByRule", () => {
  it("ファイル名と本文マーカーが揃えばスキルシートと判定する", () => {
    const r = classifySkillsheetByRule(SKILLSHEET_TEXT, "スキルシート_山田.xlsx");
    expect(r.is_skillsheet).toBe(true);
  });

  it("マーカーが3つ以上あればファイル名が無関係でも判定する", () => {
    const r = classifySkillsheetByRule(SKILLSHEET_TEXT, "document.pdf");
    expect(r.is_skillsheet).toBe(true);
  });

  it("マーカーが少ない一般文書はスキルシートではない", () => {
    const r = classifySkillsheetByRule(
      "来週の定例会議の議事録です。参加者：営業部一同",
      "議事録.docx"
    );
    expect(r.is_skillsheet).toBe(false);
    expect(r.skills).toEqual([]);
  });

  it("氏名行から人名を抽出する", () => {
    const r = classifySkillsheetByRule(SKILLSHEET_TEXT, "スキルシート.xlsx");
    expect(r.person_name).toBe("山田");
  });

  it("稼働行から開始時期を抽出する（YYYY年M月 → 月初日）", () => {
    const r = classifySkillsheetByRule(SKILLSHEET_TEXT, "スキルシート.xlsx");
    expect(r.available_from).toBe("2026-08-01");
  });

  it("即日は基準日を返す", () => {
    const text = "氏名：佐藤\n最寄駅：新宿\n経験年数：5年\n稼働：即日可能";
    const r = classifySkillsheetByRule(text, "経歴書.xlsx", new Date("2026-07-06"));
    expect(r.available_from).toBe("2026-07-06");
  });

  it("「氏名欄に記入してください」のような文言を人名として誤抽出しない", () => {
    const text = "氏名欄に記入してください\n最寄駅：新宿\n経験年数：5年\n稼働：即日可能";
    const r = classifySkillsheetByRule(text, "経歴書.xlsx");
    expect(r.person_name).toBeNull();
  });

  it("「氏名等の個人情報」のような文言を人名として誤抽出しない", () => {
    const text = "氏名等の個人情報を含む\n最寄駅：新宿\n経験年数：5年\n稼働：即日可能";
    const r = classifySkillsheetByRule(text, "経歴書.xlsx");
    expect(r.person_name).toBeNull();
  });
});

describe("extractSkills", () => {
  it("辞書にある技術を抽出する", () => {
    expect(extractSkills("JavaとSpring Boot、AWSの経験があります")).toEqual(
      expect.arrayContaining(["Java", "Spring Boot", "AWS"])
    );
  });

  it("短い語は単語境界を考慮する（GoingはGoにならない）", () => {
    expect(extractSkills("Going to school")).not.toContain("Go");
    expect(extractSkills("Go言語での開発")).toContain("Go");
  });

  it("C++やC#を正しく抽出する", () => {
    const skills = extractSkills("C++とC#の経験あり");
    expect(skills).toContain("C++");
    expect(skills).toContain("C#");
  });

  it("より長いキーワードに完全に内包される短いキーワードは除外する", () => {
    expect(extractSkills("MySQLの経験があります")).not.toContain("SQL");
    expect(extractSkills("Spring Bootでの開発")).not.toContain("Spring");
  });

  it("独立に出現していれば短いキーワードも長いキーワードも両方残る", () => {
    const skills = extractSkills("JavaとJavaScriptの経験");
    expect(skills).toContain("Java");
    expect(skills).toContain("JavaScript");
  });
});
