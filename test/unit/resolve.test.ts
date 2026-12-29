import { describe, it, expect, beforeEach, afterEach } from "vite-plus/test";
import {
  detectAvailableProviders,
  resolveDefaultProvider,
  listProviders,
} from "../../src/core/resolve.ts";

const envKeys = [
  "EXA_API_KEY",
  "BRAVE_API_KEY",
  "CERAMIC_API_KEY",
  "CONTEXT_DEV_API_KEY",
  "FIRECRAWL_API_KEY",
  "JINA_API_KEY",
  "MARGINALIA_API_KEY",
  "MOJEEK_API_KEY",
  "OPENAI_CODEX_ACCESS_TOKEN",
  "OPENAI_CODEX_ACCOUNT_ID",
  "TAVILY_API_KEY",
  "TINYFISH_API_KEY",
  "SERPAPI_API_KEY",
  "SERPBASE_API_KEY",
] as const;

describe("resolve", () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] !== undefined) {
        process.env[key] = savedEnv[key];
      } else {
        delete process.env[key];
      }
    }
  });

  describe("detectAvailableProviders", () => {
    it("should detect provider when its env var is set", () => {
      process.env.EXA_API_KEY = "test-key";
      const available = detectAvailableProviders();
      expect(available).toContain("exa");
    });

    it("should detect multiple providers", () => {
      process.env.EXA_API_KEY = "test-key";
      process.env.BRAVE_API_KEY = "test-key";
      process.env.CONTEXT_DEV_API_KEY = "test-key";
      process.env.JINA_API_KEY = "test-key";
      process.env.MOJEEK_API_KEY = "test-key";
      process.env.TINYFISH_API_KEY = "test-key";
      const available = detectAvailableProviders();
      expect(available).toContain("exa");
      expect(available).toContain("brave");
      expect(available).toContain("context");
      expect(available).toContain("jina");
      expect(available).toContain("mojeek");
      expect(available).toContain("tinyfish");
    });

    it("should always include searxng when registered", () => {
      const available = detectAvailableProviders();
      expect(available).toContain("searxng");
    });

    it("should not include providers without env vars set", () => {
      const available = detectAvailableProviders();
      expect(available).not.toContain("exa");
      expect(available).not.toContain("brave");
      expect(available).not.toContain("context");
      expect(available).not.toContain("jina");
      expect(available).not.toContain("tavily");
      expect(available).not.toContain("tinyfish");
      expect(available).not.toContain("serpapi");
      expect(available).not.toContain("serpbase");
    });
  });

  describe("resolveDefaultProvider", () => {
    it("should return brave when only BRAVE_API_KEY is set", () => {
      process.env.BRAVE_API_KEY = "test-key";
      expect(resolveDefaultProvider()).toBe("brave");
    });

    it("should prefer exa when multiple are set", () => {
      process.env.EXA_API_KEY = "test-key";
      process.env.BRAVE_API_KEY = "test-key";
      expect(resolveDefaultProvider()).toBe("exa");
    });

    it("should fall back to searxng when no API keys set", () => {
      expect(resolveDefaultProvider()).toBe("searxng");
    });
  });

  describe("listProviders", () => {
    it("should return all builtin providers", () => {
      const list = listProviders();
      const names = list.map((p) => p.name);
      expect(names).toContain("brave");
      expect(names).toContain("context");
      expect(names).toContain("exa");
      expect(names).toContain("jina");
      expect(names).toContain("searxng");
      expect(names).toContain("serpapi");
      expect(names).toContain("serpbase");
      expect(names).toContain("tavily");
      expect(names).toContain("tinyfish");
    });

    it("should mark configured providers correctly", () => {
      process.env.EXA_API_KEY = "test-key";
      const list = listProviders();
      const exa = list.find((p) => p.name === "exa");
      const brave = list.find((p) => p.name === "brave");
      expect(exa?.configured).toBe(true);
      expect(brave?.configured).toBe(false);
    });

    it("should set envVar to null for searxng", () => {
      const list = listProviders();
      const searxng = list.find((p) => p.name === "searxng");
      expect(searxng?.envVar).toBeNull();
    });

    it("should set correct envVar for api-key providers", () => {
      const list = listProviders();
      const brave = list.find((p) => p.name === "brave");
      const context = list.find((p) => p.name === "context");
      const tinyfish = list.find((p) => p.name === "tinyfish");
      expect(brave?.envVar).toBe("BRAVE_API_KEY");
      expect(context?.envVar).toBe("CONTEXT_DEV_API_KEY");
      expect(tinyfish?.envVar).toBe("TINYFISH_API_KEY");
    });

    it("should expose the effective search filter matrix", () => {
      const matrix = Object.fromEntries(
        listProviders().map(({ name, searchFilters, searchCategories }) => [
          name,
          {
            filters: searchFilters,
            ...(searchCategories === undefined ? {} : { categories: searchCategories }),
          },
        ]),
      );

      expect(matrix).toEqual({
        brave: { filters: ["startPublishedDate", "endPublishedDate"] },
        ceramic: { filters: [] },
        "openai-codex": { filters: [] },
        context: { filters: ["includeDomains", "excludeDomains"] },
        exa: {
          filters: [
            "includeDomains",
            "excludeDomains",
            "category",
            "startPublishedDate",
            "endPublishedDate",
          ],
        },
        firecrawl: {
          filters: ["includeDomains", "excludeDomains", "sources", "categories"],
        },
        jina: {
          filters: ["includeDomains", "category"],
          categories: ["web", "images", "news"],
        },
        marginalia: { filters: [] },
        mojeek: {
          filters: ["includeDomains", "excludeDomains", "startPublishedDate", "endPublishedDate"],
        },
        tavily: {
          filters: [
            "includeDomains",
            "excludeDomains",
            "category",
            "startPublishedDate",
            "endPublishedDate",
          ],
          categories: ["general", "news", "finance"],
        },
        tinyfish: {
          filters: [
            "includeDomains",
            "excludeDomains",
            "category",
            "startPublishedDate",
            "endPublishedDate",
          ],
          categories: ["news", "research_paper"],
        },
        serpapi: { filters: ["startPublishedDate", "endPublishedDate"] },
        serpbase: {
          filters: ["category"],
          categories: ["images", "image", "news", "videos", "video"],
        },
        searxng: { filters: ["category"] },
      });
    });

    it("should expose complete registered capability metadata", () => {
      const matrix = Object.fromEntries(
        listProviders().map(({ name, capabilities }) => [name, capabilities]),
      );

      expect(matrix.brave).toEqual({
        search: {
          supported: true,
          filters: ["startPublishedDate", "endPublishedDate"],
          contentOptions: [],
          pagination: true,
          resultLimit: { default: 10, maximum: 20 },
          resultFields: ["publishedDate", "favicon", "text"],
        },
        searchImage: { supported: false },
        read: { supported: false },
      });
      expect(matrix.context).toEqual({
        search: {
          supported: true,
          filters: ["includeDomains", "excludeDomains"],
          contentOptions: [],
          resultLimit: { default: 10, maximum: 100 },
          resultFields: ["text", "metadata"],
        },
        searchImage: { supported: false },
        read: {
          supported: true,
          options: ["format", "targetSelector", "removeSelector", "timeout", "noCache"],
          formats: ["markdown", "html"],
        },
      });
      expect(matrix.exa).toEqual({
        search: {
          supported: true,
          filters: [
            "includeDomains",
            "excludeDomains",
            "category",
            "startPublishedDate",
            "endPublishedDate",
          ],
          contentOptions: ["highlights", "summary", "fullText"],
          resultLimit: { default: 10, maximum: 100 },
          resultFields: [
            "score",
            "publishedDate",
            "author",
            "image",
            "favicon",
            "text",
            "highlights",
            "summary",
            "metadata",
          ],
        },
        searchImage: { supported: false },
        read: {
          supported: true,
          options: ["timeout", "noCache"],
          formats: ["markdown"],
        },
      });
      expect(matrix.firecrawl).toEqual({
        search: {
          supported: true,
          filters: ["includeDomains", "excludeDomains", "sources", "categories"],
          contentOptions: ["highlights"],
          resultLimit: { default: 10, maximum: 100 },
          resultFields: ["publishedDate", "image", "text", "metadata"],
        },
        searchImage: { supported: false },
        read: {
          supported: true,
          options: ["format", "targetSelector", "removeSelector", "timeout", "noCache"],
          formats: ["markdown", "html"],
        },
      });
      expect(matrix.jina).toEqual({
        search: {
          supported: true,
          filters: ["includeDomains", "category"],
          categories: ["web", "images", "news"],
          contentOptions: [],
          resultLimit: { default: 10, maximum: 20 },
          resultFields: ["publishedDate", "image", "text", "metadata"],
        },
        searchImage: { supported: false },
        read: {
          supported: true,
          options: [
            "format",
            "maxTokens",
            "targetSelector",
            "removeSelector",
            "timeout",
            "noCache",
          ],
          formats: ["markdown", "text", "html"],
        },
      });
      expect(matrix.marginalia).toMatchObject({
        search: {
          supported: true,
          filters: [],
          contentOptions: [],
          pagination: true,
          resultLimit: { default: 10, maximum: 100 },
          resultFields: [],
        },
        searchImage: { supported: false },
        read: { supported: false },
      });
      expect(matrix.mojeek).toMatchObject({
        search: {
          supported: true,
          contentOptions: [],
          pagination: true,
          resultLimit: { default: 10 },
          resultFields: ["score", "publishedDate", "image", "metadata"],
        },
        searchImage: { supported: false },
        read: { supported: false },
      });
      expect(matrix.serpapi).toEqual({
        search: {
          supported: true,
          filters: ["startPublishedDate", "endPublishedDate"],
          contentOptions: [],
          pagination: true,
          resultLimit: { default: 10 },
          resultFields: ["publishedDate", "image", "favicon", "metadata"],
        },
        searchImage: {
          supported: true,
          resultLimit: { default: 10 },
        },
        read: { supported: false },
      });
      expect(matrix.serpbase).toMatchObject({
        search: {
          supported: true,
          contentOptions: [],
          pagination: true,
          resultLimit: { default: 10, maximum: 20 },
          resultFields: ["publishedDate", "image", "favicon", "metadata"],
        },
      });
      expect(matrix.tavily).toMatchObject({
        search: {
          supported: true,
          contentOptions: ["summary", "fullText"],
          resultLimit: { default: 10, maximum: 20 },
          resultFields: ["score", "publishedDate", "text"],
        },
      });
      expect(matrix.tinyfish).toMatchObject({
        search: {
          supported: true,
          contentOptions: [],
          pagination: true,
          resultLimit: { default: 10 },
          resultFields: ["publishedDate", "author", "metadata"],
        },
        read: {
          supported: true,
          options: ["format", "targetSelector", "removeSelector", "timeout", "noCache"],
          formats: ["markdown", "html"],
        },
      });
      expect(matrix.searxng).toMatchObject({
        search: {
          supported: true,
          contentOptions: [],
          pagination: true,
          resultFields: ["score", "publishedDate", "image", "metadata"],
        },
      });
    });
  });
});
