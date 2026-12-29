/**
 * One row per built-in provider, shared by the landing grid, the sidebar icons, the explorer
 * and the `::provider-facts` strip. Capability columns mirror `listProviders()` on the library;
 * regenerate the matrix with `node -e 'import("@agntn/web").then(m => console.log(JSON.stringify(m.listProviders())))'`.
 */
export interface ProviderInfo {
  /** Registry key, the value passed to `create()` and reported as `provider`. */
  readonly key: string;
  readonly label: string;
  readonly icon: string;
  /** Environment variable read by `create()`; null when registration is enough. */
  readonly envVar: string | null;
  /** Where the key travels. */
  readonly auth: string;
  /** Default API host passed to the constructor. */
  readonly host: string;
  readonly freeTier: string;
  readonly search: boolean;
  readonly searchImage: boolean;
  readonly read: boolean;
  readonly filters: readonly string[];
  readonly categories: readonly string[];
  readonly contentOptions: readonly string[];
  readonly pagination: boolean;
  readonly resultLimit: string;
  readonly resultFields: readonly string[];
  readonly readFormats: readonly string[];
  readonly readOptions: readonly string[];
  /** One sentence on what the adapter talks to, for the roster and the dossier. */
  readonly about: string;
  readonly to: string;
}

export const PROVIDERS: readonly ProviderInfo[] = [
  {
    key: "brave",
    label: "Brave",
    icon: "i-simple-icons-brave",
    envVar: "BRAVE_API_KEY",
    auth: "X-Subscription-Token header",
    host: "api.search.brave.com",
    freeTier: "2k queries a month",
    search: true,
    searchImage: false,
    read: false,
    filters: ["startPublishedDate", "endPublishedDate"],
    categories: [],
    contentOptions: [],
    pagination: true,
    resultLimit: "10, up to 20",
    resultFields: ["publishedDate", "favicon", "text"],
    readFormats: [],
    readOptions: [],
    about:
      "The Brave Search API, one GET per page, with extra snippets joined into text and a continuation that carries the offset.",
    to: "/providers/brave",
  },
  {
    key: "ceramic",
    label: "Ceramic",
    icon: "i-lucide-layers",
    envVar: "CERAMIC_API_KEY",
    auth: "Bearer token",
    host: "api.ceramic.ai",
    freeTier: "1,000 free queries",
    search: true,
    searchImage: false,
    read: false,
    filters: [],
    categories: [],
    contentOptions: [],
    pagination: false,
    resultLimit: "10, up to 20",
    resultFields: [],
    readFormats: [],
    readOptions: [],
    about: "Keyword search with up to 50 words per query. Even a long description is a snippet.",
    to: "/providers/ceramic",
  },
  {
    key: "context",
    label: "Context.dev",
    icon: "i-lucide-book-text",
    envVar: "CONTEXT_DEV_API_KEY",
    auth: "Bearer header",
    host: "api.context.dev",
    freeTier: "credit based",
    search: true,
    searchImage: false,
    read: true,
    filters: ["includeDomains", "excludeDomains"],
    categories: [],
    contentOptions: [],
    pagination: false,
    resultLimit: "10, up to 100",
    resultFields: ["text", "metadata"],
    readFormats: ["markdown", "html"],
    readOptions: ["format", "targetSelector", "removeSelector", "timeout", "noCache"],
    about:
      "The Context.dev API for search with Markdown ranked by relevance and for scraping pages into Markdown or HTML.",
    to: "/providers/context",
  },
  {
    key: "exa",
    label: "Exa",
    icon: "i-lucide-sparkles",
    envVar: "EXA_API_KEY",
    auth: "x-api-key header",
    host: "api.exa.ai",
    freeTier: "1k queries a month",
    search: true,
    searchImage: false,
    read: true,
    filters: ["includeDomains", "excludeDomains", "category", "startPublishedDate", "endPublishedDate"],
    categories: [],
    contentOptions: ["highlights", "summary", "fullText"],
    pagination: false,
    resultLimit: "10, up to 100",
    resultFields: ["score", "publishedDate", "author", "image", "favicon", "text", "highlights", "summary", "metadata"],
    readFormats: ["markdown"],
    readOptions: ["timeout", "noCache"],
    about:
      "The Exa neural search API, the richest result shape of the built-ins, with highlights by default and summaries and full text on request, and Exa Contents for reading pages.",
    to: "/providers/exa",
  },
  {
    key: "firecrawl",
    label: "Firecrawl",
    icon: "i-lucide-flame",
    envVar: "FIRECRAWL_API_KEY",
    auth: "Bearer header",
    host: "api.firecrawl.dev",
    freeTier: "credit based",
    search: true,
    searchImage: false,
    read: true,
    filters: ["includeDomains", "excludeDomains", "sources", "categories"],
    categories: [],
    contentOptions: ["highlights"],
    pagination: false,
    resultLimit: "10, up to 100",
    resultFields: ["publishedDate", "image", "text", "metadata"],
    readFormats: ["markdown", "html"],
    readOptions: ["format", "targetSelector", "removeSelector", "timeout", "noCache"],
    about:
      "The Firecrawl v2 API for search with scraped passages and for scraping a page into Markdown or HTML.",
    to: "/providers/firecrawl",
  },
  {
    key: "jina",
    label: "Jina",
    icon: "i-lucide-file-text",
    envVar: "JINA_API_KEY",
    auth: "Bearer header, optional for read",
    host: "s.jina.ai, r.jina.ai",
    freeTier: "key required for search, optional for read",
    search: true,
    searchImage: false,
    read: true,
    filters: ["includeDomains", "category"],
    categories: ["web", "images", "news"],
    contentOptions: [],
    pagination: false,
    resultLimit: "10, up to 20",
    resultFields: ["publishedDate", "image", "text", "metadata"],
    readFormats: ["markdown", "text", "html"],
    readOptions: ["format", "maxTokens", "targetSelector", "removeSelector", "timeout", "noCache"],
    about:
      "Jina's s.jina.ai for search and r.jina.ai for reading, the default reader, with an optional key.",
    to: "/providers/jina",
  },
  {
    key: "marginalia",
    label: "Marginalia",
    icon: "i-lucide-notebook-text",
    envVar: "MARGINALIA_API_KEY",
    auth: "API-Key header",
    host: "api2.marginalia-search.com",
    freeTier: "shared public key, free own key by email",
    search: true,
    searchImage: false,
    read: false,
    filters: [],
    categories: [],
    contentOptions: [],
    pagination: true,
    resultLimit: "10, up to 100",
    resultFields: [],
    readFormats: [],
    readOptions: [],
    about:
      "Marginalia Search, an independent index of small personal sites and plain text pages, usable without a key when you name it.",
    to: "/providers/marginalia",
  },
  {
    key: "mojeek",
    label: "Mojeek",
    icon: "i-simple-icons-mojeek",
    envVar: "MOJEEK_API_KEY",
    auth: "query parameter",
    host: "api.mojeek.com",
    freeTier: "limited trial",
    search: true,
    searchImage: false,
    read: false,
    filters: ["includeDomains", "excludeDomains", "startPublishedDate", "endPublishedDate"],
    categories: [],
    contentOptions: [],
    pagination: true,
    resultLimit: "10",
    resultFields: ["score", "publishedDate", "image", "metadata"],
    readFormats: [],
    readOptions: [],
    about:
      "The Mojeek Search API, an independent index with classic SERP metadata, domain and date filters and paging.",
    to: "/providers/mojeek",
  },
  {
    key: "openai-codex",
    label: "OpenAI Codex",
    icon: "i-lucide-search",
    envVar: "OPENAI_CODEX_ACCESS_TOKEN",
    auth: "Existing Pi, OMP, Codex or OpenCode OAuth login",
    host: "chatgpt.com/backend-api/codex/responses",
    freeTier: "Codex account access and usage limits",
    search: true,
    searchImage: false,
    read: false,
    filters: [],
    categories: [],
    contentOptions: ["summary"],
    pagination: false,
    resultLimit: "10, up to 100 sources locally",
    resultFields: [],
    readFormats: [],
    readOptions: [],
    about:
      "Hosted web search through the ChatGPT Codex backend using an existing Pi, OMP, Codex or OpenCode login. Native sources, not snippets invented by the model.",
    to: "/providers/openai-codex",
  },
  {
    key: "searxng",
    label: "SearXNG",
    icon: "i-simple-icons-searxng",
    envVar: null,
    auth: "none, self-hosted",
    host: "localhost:8080 by default",
    freeTier: "your own instance",
    search: true,
    searchImage: false,
    read: false,
    filters: ["category"],
    categories: [],
    contentOptions: [],
    pagination: true,
    resultLimit: "what the instance returns",
    resultFields: ["score", "publishedDate", "image", "metadata"],
    readFormats: [],
    readOptions: [],
    about:
      "A self-hosted SearXNG metasearch instance, no key, with a reachability probe and the engines behind each result in metadata.",
    to: "/providers/searxng",
  },
  {
    key: "serpapi",
    label: "SerpAPI",
    icon: "i-lucide-scan-search",
    envVar: "SERPAPI_API_KEY",
    auth: "query parameter",
    host: "serpapi.com",
    freeTier: "250 searches a month",
    search: true,
    searchImage: true,
    read: false,
    filters: ["startPublishedDate", "endPublishedDate"],
    categories: [],
    contentOptions: [],
    pagination: true,
    resultLimit: "10",
    resultFields: ["publishedDate", "image", "favicon", "metadata"],
    readFormats: [],
    readOptions: [],
    about:
      "SerpAPI's Google endpoints for classic SERP results and Google Lens for reverse image search.",
    to: "/providers/serpapi",
  },
  {
    key: "serpbase",
    label: "SerpBase",
    icon: "i-lucide-layers",
    envVar: "SERPBASE_API_KEY",
    auth: "X-API-Key header",
    host: "api.serpbase.dev",
    freeTier: "100 searches to start",
    search: true,
    searchImage: false,
    read: false,
    filters: ["category"],
    categories: ["images", "image", "news", "videos", "video"],
    contentOptions: [],
    pagination: true,
    resultLimit: "10, up to 20",
    resultFields: ["publishedDate", "image", "favicon", "metadata"],
    readFormats: [],
    readOptions: [],
    about:
      "SerpBase's Google SERP endpoints, with a category that picks the web, images, news or videos endpoint.",
    to: "/providers/serpbase",
  },
  {
    key: "tavily",
    label: "Tavily",
    icon: "i-lucide-compass",
    envVar: "TAVILY_API_KEY",
    auth: "request body for search, Bearer header for read",
    host: "api.tavily.com",
    freeTier: "1k queries a month",
    search: true,
    searchImage: false,
    read: true,
    filters: ["includeDomains", "excludeDomains", "category", "startPublishedDate", "endPublishedDate"],
    categories: ["general", "news", "finance"],
    contentOptions: ["summary", "fullText"],
    pagination: false,
    resultLimit: "10, up to 20",
    resultFields: ["score", "publishedDate", "text"],
    readFormats: ["markdown", "text"],
    readOptions: ["format", "timeout"],
    about:
      "The Tavily search API, with an optional generated answer in response metadata, and Tavily Extract for reading pages.",
    to: "/providers/tavily",
  },
  {
    key: "tinyfish",
    label: "TinyFish",
    icon: "i-lucide-fish",
    envVar: "TINYFISH_API_KEY",
    auth: "X-API-Key header",
    host: "api.search.tinyfish.ai",
    freeTier: "free at $0, Search access required",
    search: true,
    searchImage: false,
    read: true,
    filters: ["includeDomains", "excludeDomains", "category", "startPublishedDate", "endPublishedDate"],
    categories: ["news", "research_paper"],
    contentOptions: [],
    pagination: true,
    resultLimit: "10",
    resultFields: ["publishedDate", "author", "metadata"],
    readFormats: ["markdown", "html"],
    readOptions: ["format", "targetSelector", "removeSelector", "timeout", "noCache"],
    about:
      "TinyFish Search for news and research results with publisher metadata, and TinyFish Fetch for reading pages.",
    to: "/providers/tinyfish",
  },
];

const BY_KEY = new Map(PROVIDERS.map((provider) => [provider.key, provider]));

export function providerInfo(key: string): ProviderInfo | undefined {
  return BY_KEY.get(key);
}

export function providerLabel(key: string): string {
  return providerInfo(key)?.label ?? key;
}

export function providerIcon(key: string): string {
  return providerInfo(key)?.icon ?? "i-lucide-globe";
}

/** Named in the landing hero, the SEO description and the OG image, in this order; the rest is counted. */
export const HEADLINE_PROVIDERS = ["brave", "exa", "tavily", "firecrawl", "jina", "searxng"].map(providerLabel);

/** How many providers the headline leaves out. */
export const UNNAMED_PROVIDER_COUNT = PROVIDERS.length - HEADLINE_PROVIDERS.length;

export const SEARCH_PROVIDERS = PROVIDERS.filter((provider) => provider.search);
export const READ_PROVIDERS = PROVIDERS.filter((provider) => provider.read);
export const IMAGE_PROVIDERS = PROVIDERS.filter((provider) => provider.searchImage);
