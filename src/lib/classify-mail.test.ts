import { describe, it, expect } from "vitest";
import { classifyByRule } from "./classify-mail";

describe("classifyByRule カテゴリ判定（スコアリング）", () => {
  it("【要員】件名は本文に案件語があっても人材関連になる", () => {
    const r = classifyByRule(
      "【要員】Javaエンジニアのご紹介（即日稼働可能）",
      "お世話になっております。弊社要員のご紹介です。開発案件がございましたらご連絡ください。"
    );
    expect(r.category).toBe("人材関連");
  });

  it("【案件】件名はエンジニア募集本文でも案件・プロジェクトになる", () => {
    const r = classifyByRule(
      "【案件】金融系システム開発 Javaエンジニア募集",
      "常駐案件です。商流：エンド直。フルリモート可。"
    );
    expect(r.category).toBe("案件・プロジェクト");
  });

  it("スキルシート送付メールは人材関連になる", () => {
    const r = classifyByRule(
      "スキルシート送付の件",
      "ご依頼いただいた技術者のスキルシートをお送りします。単価は別途ご相談ください。"
    );
    expect(r.category).toBe("人材関連");
  });

  it("どのキーワードにも該当しなければその他", () => {
    const r = classifyByRule("週末の飲み会について", "金曜19時からです。");
    expect(r.category).toBe("その他");
  });

  it("優先度: 至急を含むと高", () => {
    const r = classifyByRule("【至急】ご確認ください", "本日中にお願いします。");
    expect(r.priority).toBe("高");
  });

  it("優先度: 依頼語のみは中・要対応フラグが立つ", () => {
    const r = classifyByRule("資料のご確認", "ご確認ください。");
    expect(r.priority).toBe("中");
    expect(r.action_required).toBe(true);
  });

  it("本文3000文字以降のキーワードは加点されない", () => {
    const padding = "あ".repeat(3000);
    const r = classifyByRule("こんにちは", `${padding}要員 スキルシート 技術者`);
    expect(r.category).toBe("その他");
  });
});
