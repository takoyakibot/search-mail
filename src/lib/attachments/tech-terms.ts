// ========================================
// 技術用語辞書（スキルシートのローカル抽出用）
// ========================================
//
// 新しい技術を拾いたい場合は、ここに { canonical, aliases } を追記するだけ。
// - canonical: 正規化後に出力される表記
// - aliases:   本文中で出現しうる表記ゆれ（大文字小文字・全角半角は自動吸収）
//
// 外部APIを使わずローカルでマッチングするため、コスト0円・外部送信なし。

export type TechTerm = {
  canonical: string;
  aliases: string[];
};

export const TECH_TERMS: TechTerm[] = [
  // --- プログラミング言語 ---
  { canonical: "Java", aliases: ["java"] },
  { canonical: "JavaScript", aliases: ["javascript", "js", "ecmascript"] },
  { canonical: "TypeScript", aliases: ["typescript", "ts"] },
  { canonical: "Python", aliases: ["python", "py"] },
  { canonical: "Go", aliases: ["go", "golang"] },
  { canonical: "Ruby", aliases: ["ruby"] },
  { canonical: "PHP", aliases: ["php"] },
  { canonical: "C", aliases: ["c言語", "c language"] },
  { canonical: "C++", aliases: ["c++", "cpp"] },
  { canonical: "C#", aliases: ["c#", "csharp", "c sharp"] },
  { canonical: "Kotlin", aliases: ["kotlin"] },
  { canonical: "Swift", aliases: ["swift"] },
  { canonical: "Objective-C", aliases: ["objective-c", "objc", "objective c"] },
  { canonical: "Scala", aliases: ["scala"] },
  { canonical: "Rust", aliases: ["rust"] },
  { canonical: "Perl", aliases: ["perl"] },
  { canonical: "R", aliases: ["r言語"] },
  { canonical: "VB.NET", aliases: ["vb.net", "vbnet", "visual basic"] },
  { canonical: "VBA", aliases: ["vba"] },
  { canonical: "COBOL", aliases: ["cobol"] },
  { canonical: "Dart", aliases: ["dart"] },
  { canonical: "Groovy", aliases: ["groovy"] },
  { canonical: "Shell", aliases: ["shell", "bash", "shellscript", "シェルスクリプト"] },
  { canonical: "SQL", aliases: ["sql"] },
  { canonical: "PL/SQL", aliases: ["pl/sql", "plsql"] },

  // --- フロントエンド / Node ---
  { canonical: "React", aliases: ["react", "react.js", "reactjs"] },
  { canonical: "Vue.js", aliases: ["vue", "vue.js", "vuejs"] },
  { canonical: "Angular", aliases: ["angular", "angularjs"] },
  { canonical: "Next.js", aliases: ["next.js", "nextjs"] },
  { canonical: "Nuxt.js", aliases: ["nuxt.js", "nuxtjs", "nuxt"] },
  { canonical: "Svelte", aliases: ["svelte"] },
  { canonical: "jQuery", aliases: ["jquery"] },
  { canonical: "Node.js", aliases: ["node.js", "nodejs", "node"] },

  // --- バックエンド / フレームワーク ---
  { canonical: "Spring", aliases: ["spring", "spring boot", "springboot"] },
  { canonical: "Django", aliases: ["django"] },
  { canonical: "Flask", aliases: ["flask"] },
  { canonical: "FastAPI", aliases: ["fastapi"] },
  { canonical: "Ruby on Rails", aliases: ["rails", "ruby on rails", "ror"] },
  { canonical: "Laravel", aliases: ["laravel"] },
  { canonical: "Express", aliases: ["express", "express.js"] },
  { canonical: ".NET", aliases: [".net", "dotnet", "asp.net", "asp.net core"] },
  { canonical: "Struts", aliases: ["struts"] },
  { canonical: "Symfony", aliases: ["symfony"] },

  // --- モバイル ---
  { canonical: "Android", aliases: ["android"] },
  { canonical: "iOS", aliases: ["ios"] },
  { canonical: "Flutter", aliases: ["flutter"] },
  { canonical: "React Native", aliases: ["react native"] },

  // --- クラウド / インフラ ---
  { canonical: "AWS", aliases: ["aws", "amazon web services"] },
  { canonical: "GCP", aliases: ["gcp", "google cloud", "google cloud platform"] },
  { canonical: "Azure", aliases: ["azure", "microsoft azure"] },
  { canonical: "Docker", aliases: ["docker"] },
  { canonical: "Kubernetes", aliases: ["kubernetes", "k8s"] },
  { canonical: "Terraform", aliases: ["terraform"] },
  { canonical: "Ansible", aliases: ["ansible"] },
  { canonical: "Jenkins", aliases: ["jenkins"] },
  { canonical: "GitHub Actions", aliases: ["github actions"] },
  { canonical: "CircleCI", aliases: ["circleci"] },

  // --- データベース ---
  { canonical: "MySQL", aliases: ["mysql"] },
  { canonical: "PostgreSQL", aliases: ["postgresql", "postgres"] },
  { canonical: "Oracle", aliases: ["oracle", "oracle db"] },
  { canonical: "SQL Server", aliases: ["sql server", "sqlserver", "mssql"] },
  { canonical: "MongoDB", aliases: ["mongodb", "mongo"] },
  { canonical: "Redis", aliases: ["redis"] },
  { canonical: "SQLite", aliases: ["sqlite"] },
  { canonical: "DynamoDB", aliases: ["dynamodb"] },
  { canonical: "Elasticsearch", aliases: ["elasticsearch", "elastic search"] },
  { canonical: "MariaDB", aliases: ["mariadb"] },

  // --- OS ---
  { canonical: "Linux", aliases: ["linux"] },
  { canonical: "Windows", aliases: ["windows"] },
  { canonical: "Unix", aliases: ["unix"] },
  { canonical: "CentOS", aliases: ["centos"] },
  { canonical: "Ubuntu", aliases: ["ubuntu"] },
  { canonical: "RedHat", aliases: ["redhat", "red hat", "rhel"] },

  // --- バージョン管理 / ツール ---
  { canonical: "Git", aliases: ["git"] },
  { canonical: "SVN", aliases: ["svn", "subversion"] },
  { canonical: "JIRA", aliases: ["jira"] },
  { canonical: "Confluence", aliases: ["confluence"] },
  { canonical: "Backlog", aliases: ["backlog"] },

  // --- その他 ---
  { canonical: "GraphQL", aliases: ["graphql"] },
  { canonical: "gRPC", aliases: ["grpc"] },
  { canonical: "Kafka", aliases: ["kafka"] },
  { canonical: "Hadoop", aliases: ["hadoop"] },
  { canonical: "Spark", aliases: ["spark", "apache spark"] },
  { canonical: "TensorFlow", aliases: ["tensorflow"] },
  { canonical: "PyTorch", aliases: ["pytorch"] },
  { canonical: "Salesforce", aliases: ["salesforce"] },
  { canonical: "SAP", aliases: ["sap"] },
];

// 全角英数字・全角スペースを半角化し、小文字に統一する
export function normalizeForMatch(s: string): string {
  return s
    .replace(/[！-～]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) - 0xfee0)
    )
    .replace(/　/g, " ")
    .toLowerCase();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 隣接が英数記号の場合は別単語の一部とみなしてマッチさせない
// （例: "google" の中の "go"、"react" の中の "c" を誤検出しない）。
// 日本語が隣接する場合（"Java案件"）はマッチする。
const BOUNDARY = "[a-z0-9+#.]";

/**
 * テキストから登録済みの技術用語を抽出する。
 * 表記ゆれは辞書のエイリアスで吸収し、正規名の配列を返す（重複なし・登録順）。
 */
export function extractTechTerms(text: string): string[] {
  const normalized = normalizeForMatch(text);
  const found: string[] = [];

  for (const term of TECH_TERMS) {
    const hit = term.aliases.some((alias) => {
      const a = normalizeForMatch(alias);
      const re = new RegExp(`(?<!${BOUNDARY})${escapeRegExp(a)}(?!${BOUNDARY})`);
      return re.test(normalized);
    });
    if (hit) found.push(term.canonical);
  }

  return found;
}
