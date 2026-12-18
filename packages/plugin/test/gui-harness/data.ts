export interface MockEvent {
  id: string
  text: string
  normalized: string
  type: "word" | "phrase" | "sentence"
  action: "translate" | "explain" | "ask"
  result: Record<string, unknown>
  context?: Record<string, string>
  source?: Record<string, string>
  createdAt: string
}

const now = Date.now()
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString()
const daysAgo = (days: number, hour: number) => {
  const date = new Date(now - days * 86_400_000)
  date.setHours(hour, 12, 0, 0)
  return date.toISOString()
}

export function createSeedEvents(): MockEvent[] {
  return [
    {
      id: "ev-bound-ask",
      text: "bound",
      normalized: "bound",
      type: "word",
      action: "ask",
      createdAt: at(2),
      context: { sentence: "The prisoner is bound to face his execution at dawn, according to the report released on Tuesday." },
      source: { title: "Reading practice — DeepTutor", url: "https://example.com/reading", app: "edge" },
      result: {
        kind: "ask",
        text: "bound",
        question: "请再给一个软件开发场景的例句，并翻译。",
        markdown:
          "**例句**\n\nIf you store the session token in localStorage without an expiry check, it is bound to become a security risk once the token leaks.\n\n如果你把 session token 存进 localStorage 却不检查过期时间，一旦 token 泄露，它必然会变成安全隐患。\n\n- `be bound to do sth`：势必会、必然会\n- 在技术写作里常用来表达“按当前做法，结果几乎不可避免”",
        provider: "ai",
        createdAt: at(2),
      },
    },
    {
      id: "ev-bound-explain",
      text: "bound",
      normalized: "bound",
      type: "word",
      action: "explain",
      createdAt: at(9),
      context: { sentence: "The prisoner is bound to face his execution at dawn, according to the report released on Tuesday." },
      source: { title: "Reading practice — DeepTutor", url: "https://example.com/reading", app: "edge" },
      result: {
        kind: "explain",
        text: "bound",
        markdown: "## 在本句中\n\n`be bound to do sth` 表示“必然会发生、注定会”。\n\n- 语气比 `must` 更客观，强调结果不可避免\n- 注意不要和 `bind` 的“绑定”本义混淆",
        provider: "ai",
        createdAt: at(9),
      },
    },
    {
      id: "ev-bound-translate",
      text: "bound",
      normalized: "bound",
      type: "word",
      action: "translate",
      createdAt: at(15),
      context: { sentence: "The prisoner is bound to face his execution at dawn, according to the report released on Tuesday." },
      result: {
        kind: "translation",
        text: "bound",
        type: "word",
        headword: "bound",
        phonetic: { uk: "/baʊnd/", us: "/baʊnd/" },
        translation: "根据周二发布的报告，这名囚犯注定会在黎明被处决。",
        senses: [
          { partOfSpeech: "adj.", definitions: ["一定的；一定会……的（be bound to do sth）", "有义务的；受约束的（be bound to do sth / be bound by sth）"] },
          { partOfSpeech: "v.", definitions: ["bind 的过去式和过去分词", "跳跃着前行"] },
          { partOfSpeech: "n.", definitions: ["跳跃；弹跳", "界限；范围（常用 bounds）"] },
        ],
        examples: [
          { en: "If you don't hurry, you're bound to miss the train.", zh: "你要是不抓紧，一定会错过火车。" },
          { en: "The new policy is bound to affect small businesses.", zh: "新政策一定会影响小企业。" },
        ],
        note: "这里的 bound 是形容词，构成 be bound to do sth，表示“注定会/一定会做某事”。",
        provider: "ai",
        createdAt: at(15),
      },
    },
    {
      id: "ev-idempotent",
      text: "idempotent",
      normalized: "idempotent",
      type: "word",
      action: "translate",
      createdAt: at(35),
      context: { sentence: "A well-designed retry mechanism should be idempotent so repeated requests do not create duplicate orders." },
      source: { title: "Designing reliable APIs", url: "https://example.com/api-design", app: "chrome" },
      result: {
        kind: "translation",
        text: "idempotent",
        type: "word",
        headword: "idempotent",
        phonetic: { uk: "/ˌaɪdəmˈpəʊtənt/", us: "/ˌaɪdəmˈpoʊtənt/" },
        translation: "adj. 幂等的；重复执行不会改变结果的",
        senses: [{ partOfSpeech: "adj.", definitions: ["（计算机）幂等的：同一操作执行一次或多次，效果相同"] }],
        examples: [{ en: "An idempotent API is safe to retry.", zh: "幂等的 API 可以安全地重试。" }],
        // Legacy record written before UI-002: its old base-form hint must be hidden in the detail view.
        note: "已按原形 idempotent 查询。",
        provider: "dictionary",
        source: "merriam",
        createdAt: at(35),
      },
    },
    {
      id: "ev-modes",
      text: "learning modes",
      normalized: "learning modes",
      type: "phrase",
      action: "translate",
      createdAt: at(50),
      context: { sentence: "DeepTutor is an agent-native learning workspace that supports several learning modes — Chat, Quiz, Research and Visual learning — tailored to your goals." },
      result: {
        kind: "translation",
        text: "learning modes",
        type: "phrase",
        headword: "learning modes",
        translation: "学习模式",
        senses: [{ partOfSpeech: "用法", definitions: ["指学习平台或工具提供的不同学习方式，如 Chat、Quiz、Research。"] }],
        examples: [{ en: "The platform supports several learning modes for different goals.", zh: "该平台支持多种学习模式，以适应不同目标。" }],
        provider: "ai",
        createdAt: at(50),
      },
    },
    {
      id: "ev-sentence-explain",
      text: "The prisoner is bound to face his execution.",
      normalized: "the prisoner is bound to face his execution",
      type: "sentence",
      action: "explain",
      createdAt: at(70),
      context: { sentence: "The prisoner is bound to face his execution.", paragraph: "The prisoner is bound to face his execution. The report was released on Tuesday." },
      source: { title: "Reading practice — DeepTutor", url: "https://example.com/reading", app: "edge" },
      result: {
        kind: "explain",
        text: "The prisoner is bound to face his execution.",
        markdown:
          "### 句子意思\n\n直白改写：**The prisoner will certainly be executed.**\n\n### 结构拆解\n\n- `be bound to do sth`：一定会做某事；注定会做某事\n- `face his execution`：面临处决\n\n### 语气\n\n`bound to` 比 `must` 更客观，强调结果不可避免。",
        provider: "ai",
        createdAt: at(70),
      },
    },
    {
      id: "ev-deprecate",
      text: "deprecate",
      normalized: "deprecate",
      type: "word",
      action: "translate",
      createdAt: daysAgo(1, 21),
      result: {
        kind: "translation",
        text: "deprecate",
        type: "word",
        headword: "deprecate",
        phonetic: { uk: "/ˈdeprəkeɪt/", us: "/ˈdeprəkeɪt/" },
        translation: "v. 弃用；不推荐使用；反对",
        senses: [{ partOfSpeech: "v.", definitions: ["（尤指软件功能）弃用，不再推荐使用", "反对；抨击"] }],
        examples: [{ en: "This option is deprecated and will be removed in v3.", zh: "该选项已弃用，将在 v3 中移除。" }],
        provider: "ai",
        createdAt: daysAgo(1, 21),
      },
    },
    {
      id: "ev-boilerplate",
      text: "boilerplate",
      normalized: "boilerplate",
      type: "word",
      action: "explain",
      createdAt: daysAgo(3, 10),
      result: {
        kind: "explain",
        text: "boilerplate",
        markdown: "## 核心含义\n\n**boilerplate** 指“样板代码/固定套话”：每次都要写、但没什么变化的部分。\n\n- `boilerplate code`：样板代码\n- 在文档里也可指千篇一律的套话",
        provider: "ai",
        createdAt: daysAgo(3, 10),
      },
    },
  ]
}
