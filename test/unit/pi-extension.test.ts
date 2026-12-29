import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti/static";
import stringWidth from "string-width";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import webExtension, { resolveWebModuleUrl } from "../../extensions/pi/web.ts";
import {
  builtinProviders,
  Provider,
  register,
  type ProviderConfig,
  type ProviderStatus,
  type SearchRequestOptions,
  type SearchResult,
} from "../../src/index.ts";
import { resetDefaultClientForTests } from "../../src/core/client.ts";
import { providerApiKeyEnvVar } from "../../src/core/providers.ts";
import { completedEvents, sse } from "../fixtures/codex.ts";

const customProviderCleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  for (const unregister of customProviderCleanups.splice(0).reverse()) unregister();
});

type CapturedTool = Readonly<
  Pick<ToolDefinition, "name" | "label" | "parameters" | "execute" | "renderCall" | "renderResult">
>;
type CapturedCommand = Parameters<ExtensionAPI["registerCommand"]>[1];
type CapturedExtension = {
  readonly tools: Map<string, CapturedTool>;
  readonly commands: Map<string, CapturedCommand>;
};
let initialExtension: CapturedExtension | undefined;

describe("Pi extension", () => {
  beforeAll(async () => {
    initialExtension = await initializeExtension();
  });
  it("loads and types against current source instead of a stale build", () => {
    expect(fileURLToPath(resolveWebModuleUrl())).toBe(
      fileURLToPath(new URL("../../src/index.ts", import.meta.url)),
    );
    expect(
      readFileSync(new URL("../../extensions/pi/web.ts", import.meta.url), "utf8"),
    ).not.toMatch(/(?:from|import\()\s*["']@agntn\/web["']/u);
  });

  it("registers reverse image search and portable read controls", () => {
    const tools = captureTools();
    expect([...tools.keys()]).toEqual([
      "web_search",
      "web_image_search",
      "web_read",
      "web_reveal",
      "web_providers",
      "web_search_many",
      "web_read_many",
    ]);
    const read = tools.get("web_read");
    const schema = read?.parameters as {
      readonly properties?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    };
    expect(schema.properties?.maxChars).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 200_000,
    });
    expect(schema.properties?.continuation).toMatchObject({ type: "string", maxLength: 1024 });
    expect(schema.properties?.links).toMatchObject({ type: "boolean" });
    expect(schema.properties?.images).toMatchObject({ type: "boolean" });
    expect(schema.properties?.timeoutSeconds).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 3_600,
    });
  });

  it("gives every tool a compact call and result renderer", () => {
    const tools = captureTools();

    for (const tool of tools.values()) {
      expect(tool.renderCall).toBeTypeOf("function");
      expect(tool.renderResult).toBeTypeOf("function");
    }

    const search = tools.get("web_search");
    if (!search?.renderCall || !search.renderResult) throw new Error("Missing search renderers");
    const theme = {};
    const call: unknown = Reflect.apply(search.renderCall, search, [
      {
        query: "terminal-safe search",
        provider: "exa",
        maxResults: 5,
        startPublishedDate: "2026-01-01",
      },
      theme,
      { executionStarted: true, isPartial: true },
    ]);
    const result: unknown = Reflect.apply(search.renderResult, search, [
      {
        content: [{ type: "text", text: "[provider=exa] 2 results" }],
        details: { mode: "single", provider: "exa", count: 2, results: [] },
      },
      { expanded: false, isPartial: false },
      theme,
      { isError: false },
    ]);

    expect(renderedText(call)).toBe("◌ ⌕ Web Search terminal-safe search exa · top 5 · 1 filter");
    expect(renderedText(result)).toBe("✓ found 2 results · exa");
  });

  it.each([
    {
      name: "web_search_many",
      args: { queries: ["first", "second"], provider: "all", maxResults: 8 },
      row: "◌ ⌕ Search Queries 2 queries all · top 8",
      activity: "Searching",
      summary: "! 1 of 2 queries failed",
    },
    {
      name: "web_read_many",
      args: { urls: ["https://example.com/a", "https://example.com/b"], format: "markdown" },
      row: "◌ ↗ Read Pages 2 pages markdown",
      activity: "Reading",
      summary: "! 1 of 2 pages failed",
    },
  ])("shows progress and failed items for $name", ({ name, args, row, activity, summary }) => {
    const tool = captureTools().get(name);
    if (!tool?.renderCall || !tool.renderResult) throw new Error(`Missing renderers for ${name}`);
    const call: unknown = Reflect.apply(tool.renderCall, tool, [
      args,
      {},
      { executionStarted: true, isPartial: true },
    ]);
    const partial: unknown = Reflect.apply(tool.renderResult, tool, [
      { content: [] },
      { expanded: false, isPartial: true },
      {},
      { isError: false },
    ]);
    const result: unknown = Reflect.apply(tool.renderResult, tool, [
      { content: [], details: { result: [{ provider: "exa" }, { error: "down" }] } },
      { expanded: false, isPartial: false },
      {},
      { isError: false },
    ]);

    expect(renderedText(call)).toBe(row);
    expect(stringWidth(renderedText(call, 24))).toBeLessThanOrEqual(24);
    expect(renderedText(partial)).toBe(`· ${activity}`);
    expect(renderedText(result)).toBe(summary);
  });

  it("draws a reveal call and counts what the page hides", () => {
    const reveal = captureTools().get("web_reveal");
    if (!reveal?.renderCall || !reveal.renderResult) throw new Error("Missing reveal renderers");
    const theme = {};
    const call: unknown = Reflect.apply(reveal.renderCall, reveal, [
      { url: "https://gsmg.io/theseedisplanted" },
      theme,
      { executionStarted: true, isPartial: true },
    ]);
    const partial: unknown = Reflect.apply(reveal.renderResult, reveal, [
      { content: [] },
      { expanded: false, isPartial: true },
      theme,
      { isError: false },
    ]);
    const result: unknown = Reflect.apply(reveal.renderResult, reveal, [
      {
        content: [{ type: "text", text: "[reveal] https://gsmg.io/theseedisplanted" }],
        details: {
          result: {
            url: "https://gsmg.io/theseedisplanted",
            source: "https://gsmg.io/theseedisplanted",
            bytes: 1_585,
            counts: { comment: 1, hidden: 1, field: 3, meta: 6 },
            findings: [],
            truncated: true,
            omitted: 10,
          },
        },
      },
      { expanded: false, isPartial: false },
      theme,
      { isError: false },
    ]);

    expect(renderedText(call)).toBe("◌ ◐ Web Reveal https://gsmg.io/theseedisplanted");
    expect(renderedText(partial)).toBe("· Revealing");
    expect(renderedText(result)).toBe(
      "✓ revealed 1 comment · 1 hidden element · 3 fields · truncated",
    );
  });

  it("renders Pi failures from the render context and strips terminal controls", () => {
    const read = captureTools().get("web_read");
    if (!read?.renderCall || !read.renderResult) throw new Error("Missing read renderers");
    const theme = {};
    const call: unknown = Reflect.apply(read.renderCall, read, [
      { url: `https://example.com/${"a".repeat(160)}\u001B]0;bad\u0007page`, provider: "auto" },
      theme,
      { executionStarted: false, isPartial: true },
    ]);
    const result: unknown = Reflect.apply(read.renderResult, read, [
      { content: [{ type: "text", text: "Provider failed\nforged line" }] },
      { expanded: false, isPartial: false },
      theme,
      { isError: true },
    ]);
    const partialError: unknown = Reflect.apply(read.renderResult, read, [
      { content: [{ type: "text", text: "Provider failed" }] },
      { expanded: false, isPartial: true },
      theme,
      { isError: true },
    ]);

    expect(renderedText(call)).not.toMatch(/\p{Cc}/u);
    expect(renderedText(call)).not.toContain("bad");
    expect(renderedText(call, 80).split("\n")).toHaveLength(1);
    expect(stringWidth(renderedText(call, 80))).toBeLessThanOrEqual(80);
    expect(renderedText(result)).toBe("✗ Provider failed");
    expect(renderedText(partialError)).toBe("✗ Provider failed");
  });

  it("advertises every built-in text search provider", () => {
    const searchTool = captureTools().get("web_search");
    if (!searchTool) throw new Error("web_search was not registered");

    const parameters = JSON.stringify(searchTool.parameters);
    for (const provider of builtinProviders) {
      expect(parameters).toContain(provider);
    }
    expect(parameters).toContain(builtinProviders.join(", "));
    expect(parameters).toContain('"continuation"');
    const schema = searchTool.parameters as {
      readonly properties?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    };
    expect(schema.properties?.continuation).toMatchObject({ type: "string", maxLength: 4096 });
  });

  it("executes Codex search and exposes sources and the requested answer to the model", async () => {
    vi.stubEnv("OPENAI_CODEX_ACCESS_TOKEN", "test-token");
    vi.stubEnv("OPENAI_CODEX_ACCOUNT_ID", "test-account");
    vi.stubGlobal("fetch", async () => sse(completedEvents()));
    try {
      const search = captureTools().get("web_search");
      if (!search) throw new Error("Missing search tool");
      const result: unknown = await Reflect.apply(search.execute, search, [
        "codex-test",
        { query: "public query", provider: "openai-codex", summary: true },
        undefined,
        undefined,
        undefined,
      ]);
      expect(result).toMatchObject({
        details: { result: { provider: "openai-codex", results: [{}, {}] } },
      });
      if (typeof result !== "object" || result === null || !("content" in result))
        throw new Error("Missing model content");
      const content = JSON.stringify(result.content);
      expect(content).toContain("https://example.com/");
      expect(content).toContain("Generated answer with a citation.");
      expect(content).not.toContain("test-token");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("uses the calling host login without exported tokens", async () => {
    const home = mkdtempSync(join(tmpdir(), "web-host-auth-"));
    customProviderCleanups.push(() => rmSync(home, { recursive: true, force: true }));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("OPENAI_CODEX_AUTH_SOURCE", "auto");
    vi.stubEnv("OPENAI_CODEX_ACCESS_TOKEN", "");
    vi.stubEnv("OPENAI_CODEX_ACCOUNT_ID", "");
    const claims = {
      "https://api.openai.com/auth": { chatgpt_account_id: "native-test-account" },
    };
    const accessToken = `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
    const fetchMock = vi.fn<typeof fetch>(async () => sse(completedEvents()));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const search = captureTools().get("web_search");
      if (!search) throw new Error("Missing search tool");
      const ctx = {
        modelRegistry: {
          getProviderAuthStatus: () => ({ configured: true }),
          getProviderAuth: async (provider: string) => {
            expect(provider).toBe("openai-codex");
            return { auth: { apiKey: accessToken } };
          },
        },
        sessionManager: { getSessionId: () => "host-session" },
      };
      const result: unknown = await Reflect.apply(search.execute, search, [
        "host-test",
        { query: "public query", provider: "openai-codex" },
        undefined,
        undefined,
        ctx,
      ]);
      const request = new Request(...fetchMock.mock.calls[0]);
      expect(request.headers.get("authorization")).toBe(`Bearer ${accessToken}`);
      expect(request.headers.get("chatgpt-account-id")).toBe("native-test-account");
      expect(result).toMatchObject({
        details: { result: { provider: "openai-codex", results: [{}, {}] } },
      });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it.each([
    { name: "web_search_many", args: { queries: ["first", "second"] } },
    { name: "web_read_many", args: { urls: ["https://example.com"] } },
  ])("rejects a continuation on $name", async ({ name, args }) => {
    const tool = captureTools().get(name);
    if (!tool) throw new Error(`${name} was not registered`);
    expect(tool.parameters).not.toHaveProperty("properties.continuation");
    const execution: unknown = Reflect.apply(tool.execute, tool, [
      "test-call",
      { ...args, continuation: "opaque-token" },
      undefined,
      undefined,
      undefined,
    ]);

    await expect(execution).rejects.toThrow("Invalid arguments");
  });

  it("forwards the host cancellation signal through every network tool", async () => {
    const providerName = `signalprovider${Math.random().toString(36).slice(2)}`;
    const receivedSignals: Array<AbortSignal | undefined> = [];
    class SignalProvider extends Provider {
      static readonly providerName = providerName;
      static readonly defaultBaseURL = "https://signal.example.com";

      constructor(config: Readonly<ProviderConfig>) {
        super(config, SignalProvider);
      }

      async search(_query: string, options?: SearchRequestOptions): Promise<SearchResult[]> {
        receivedSignals.push(options?.signal);
        return [];
      }

      async searchByImage(
        _url: string,
        options?: Readonly<{ signal?: Readonly<AbortSignal> }>,
      ): Promise<[]> {
        receivedSignals.push(options?.signal);
        return [];
      }

      async read(
        url: string,
        options?: Readonly<{ signal?: Readonly<AbortSignal> }>,
      ): Promise<{ url: string; content: string }> {
        receivedSignals.push(options?.signal);
        return { url, content: "page" };
      }
    }
    customProviderCleanups.push(register(SignalProvider));
    const tools = captureTools();
    const searchTool = tools.get("web_search");
    const imageTool = tools.get("web_image_search");
    const readTool = tools.get("web_read");
    const searchMany = tools.get("web_search_many");
    const readMany = tools.get("web_read_many");
    if (!searchTool || !imageTool || !readTool || !searchMany || !readMany)
      throw new Error("Web tool was not registered");
    const signal = new AbortController().signal;

    for (const [tool, params] of [
      [searchTool, { query: "test", provider: providerName }],
      [imageTool, { url: "https://example.com/image.jpg", provider: providerName }],
      [readTool, { url: "https://example.com", provider: providerName }],
      [searchMany, { queries: ["test"], provider: providerName }],
      [readMany, { urls: ["https://example.com"], provider: providerName }],
    ] as const) {
      await Reflect.apply(tool.execute.bind(tool), undefined, [
        "test-call",
        params,
        signal,
        undefined,
        undefined,
      ]);
    }

    expect(receivedSignals).toEqual([signal, signal, signal, signal, signal]);
  });

  it("gives up after timeoutSeconds through web_search and web_read", async () => {
    vi.useFakeTimers();
    const providerName = `timeoutprovider${Math.random().toString(36).slice(2)}`;
    class HangingProvider extends Provider {
      static readonly providerName = providerName;
      static readonly defaultBaseURL = "https://hanging.example.com";

      constructor(config: Readonly<ProviderConfig>) {
        super(config, HangingProvider);
      }

      search(
        _query: string,
        options?: Readonly<{ signal?: Readonly<AbortSignal> }>,
      ): Promise<SearchResult[]> {
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
            once: true,
          });
        });
      }

      read(
        _url: string,
        options?: Readonly<{ signal?: Readonly<AbortSignal> }>,
      ): Promise<{ url: string; content: string }> {
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
            once: true,
          });
        });
      }
    }
    customProviderCleanups.push(register(HangingProvider));
    const tools = captureTools();
    const searchTool = tools.get("web_search");
    const readTool = tools.get("web_read");
    if (!searchTool || !readTool) throw new Error("Web tool was not registered");

    const search = expect(
      Reflect.apply(searchTool.execute.bind(searchTool), undefined, [
        "timeout-call",
        { query: "test", provider: providerName, timeoutSeconds: 1 },
        undefined,
        undefined,
        undefined,
      ]),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    const read = expect(
      Reflect.apply(readTool.execute.bind(readTool), undefined, [
        "timeout-call",
        { url: "https://example.com", provider: providerName, timeoutSeconds: 1 },
        undefined,
        undefined,
        undefined,
      ]),
    ).rejects.toMatchObject({ name: "TimeoutError" });

    await vi.advanceTimersByTimeAsync(1_000);
    await search;
    await read;
  });

  it("executes reverse image search through the live SerpAPI provider", async () => {
    const previousKey = process.env.SERPAPI_API_KEY;
    process.env.SERPAPI_API_KEY = "test-key";
    const fetchMock = vi.fn(async (input: unknown) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input instanceof Request
              ? input.url
              : "";
      const requestUrl = new URL(url);
      expect(requestUrl.searchParams.get("engine")).toBe("google_lens");
      return new Response(
        JSON.stringify({
          search_metadata: { id: "lens-id", status: "Success" },
          visual_matches: [
            {
              position: 1,
              title: "Matching page",
              link: "https://example.com/page",
              image: "https://example.com/full.jpg",
              image_width: 1200,
              image_height: 900,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    resetDefaultClientForTests();

    try {
      const searchImageTool = captureTools().get("web_image_search");
      if (!searchImageTool) throw new Error("web_image_search was not registered");
      const execution: unknown = Reflect.apply(
        searchImageTool.execute.bind(searchImageTool),
        undefined,
        [
          "test-call",
          { url: "https://example.com/input.jpg", maxResults: 5 },
          undefined,
          undefined,
          undefined,
        ],
      );

      await expect(execution).resolves.toHaveProperty("details.result.0.provider", "serpapi");
      await expect(execution).resolves.toHaveProperty(
        "details.result.0.pageUrl",
        "https://example.com/page",
      );
      await expect(execution).resolves.toHaveProperty(
        "content.0.text",
        expect.stringContaining("[provider=serpapi]"),
      );
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      if (previousKey === undefined) delete process.env.SERPAPI_API_KEY;
      else process.env.SERPAPI_API_KEY = previousKey;
      vi.unstubAllGlobals();
      resetDefaultClientForTests();
    }
  });

  it("passes Firecrawl search options through web_search", async () => {
    const previousKey = process.env.FIRECRAWL_API_KEY;
    process.env.FIRECRAWL_API_KEY = "test-key";
    const requestBodies: unknown[] = [];
    const fetchMock = vi.fn(async (input: unknown, init?: { readonly body?: string }) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== "https://api.firecrawl.dev/v2/search") {
        throw new Error(`Unexpected request: ${url}`);
      }
      const bodyText =
        input instanceof Request
          ? await input.clone().text()
          : typeof init?.body === "string"
            ? init.body
            : "";
      requestBodies.push(JSON.parse(bodyText) as unknown);
      return new Response(
        JSON.stringify({
          success: true,
          id: "pi-request",
          warning: "Partial\u202Ecoverage",
          creditsUsed: 2,
          data: { web: [] },
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    resetDefaultClientForTests();

    try {
      const searchTool = captureTools().get("web_search");
      if (!searchTool) throw new Error("web_search was not registered");
      const execution: unknown = Reflect.apply(searchTool.execute.bind(searchTool), undefined, [
        "test-call",
        {
          query: "test query",
          provider: "firecrawl",
          highlights: false,
          sources: ["web", "news"],
          categories: ["developer"],
        },
        undefined,
        undefined,
        undefined,
      ]);

      await expect(execution).resolves.toHaveProperty("details.result.metadata", {
        id: "pi-request",
        warning: "Partial\u202Ecoverage",
        creditsUsed: 2,
      });
      await expect(execution).resolves.toHaveProperty(
        "content.0.text",
        expect.stringContaining('Provider metadata: {"id":"pi-request"'),
      );
      await expect(execution).resolves.toHaveProperty(
        "content.0.text",
        expect.not.stringContaining("\u202E"),
      );
      expect(requestBodies).toEqual([
        expect.objectContaining({
          query: "test query",
          highlights: false,
          sources: ["web", "news"],
          categories: ["developer"],
        }),
      ]);
    } finally {
      if (previousKey === undefined) delete process.env.FIRECRAWL_API_KEY;
      else process.env.FIRECRAWL_API_KEY = previousKey;
      vi.unstubAllGlobals();
      resetDefaultClientForTests();
    }
  });

  it("keeps favicons out of the model text unless asked", async () => {
    const providerName = `iconfixture${Math.random().toString(36).slice(2)}`;
    const favicon = "https://example.com/favicon.ico";
    class FaviconProvider extends Provider {
      static readonly providerName = providerName;
      static readonly defaultBaseURL = "https://favicon.example.com";

      constructor(config: Readonly<ProviderConfig>) {
        super(config, FaviconProvider);
      }

      async search(): Promise<SearchResult[]> {
        return [{ url: "https://example.com", title: "Plain", snippet: "Snippet", favicon }];
      }
    }
    customProviderCleanups.push(register(FaviconProvider));
    const searchTool = captureTools().get("web_search");
    if (!searchTool) throw new Error("Missing web_search tool");

    const lean: unknown = Reflect.apply(searchTool.execute.bind(searchTool), undefined, [
      "lean-call",
      { query: "plain query", provider: providerName },
      undefined,
      undefined,
      undefined,
    ]);
    const requested: unknown = Reflect.apply(searchTool.execute.bind(searchTool), undefined, [
      "favicon-call",
      { query: "plain query", provider: providerName, favicon: true },
      undefined,
      undefined,
      undefined,
    ]);

    await expect(lean).resolves.toHaveProperty(
      "content.0.text",
      expect.stringContaining("1. Plain\n   https://example.com\n   Snippet: Snippet"),
    );
    await expect(lean).resolves.toHaveProperty(
      "content.0.text",
      expect.not.stringContaining("Favicon"),
    );
    await expect(lean).resolves.not.toHaveProperty("details.result.results.0.favicon");
    await expect(requested).resolves.toHaveProperty(
      "content.0.text",
      expect.stringContaining(`Favicon: ${favicon}`),
    );
    await expect(requested).resolves.toHaveProperty("details.result.results.0.favicon", favicon);
  });

  it("keeps rich search fields visible to the model without bloating the command selector", async () => {
    const previousKey = process.env.EXA_API_KEY;
    process.env.EXA_API_KEY = "test-key";
    const providerName = `richfixture${Math.random().toString(36).slice(2)}`;
    const longText = `Full page text ${"x".repeat(6_000)}`;
    const richResult = {
      url: "https://example.com/rich",
      title: "Rich\u001B]0;bad\u0007 result",
      snippet: `Long snippet ${"s".repeat(6_000)}`,
      score: 0.93,
      publishedDate: "2026-09-02T12:00:00Z",
      author: `Ada Example ${"a".repeat(6_000)}`,
      image: `https://example.com/image.png?${"i".repeat(6_000)}`,
      favicon: `https://example.com/favicon.ico?${"f".repeat(6_000)}`,
      text: longText,
      highlights: ["First highlight", `Second highlight ${"h".repeat(6_000)}`],
      summary: `Short provider summary ${"y".repeat(6_000)}`,
      metadata: { relevance: "high", payload: "m".repeat(6_000) },
    } satisfies SearchResult;
    class RichFixtureProvider extends Provider {
      static readonly providerName = providerName;
      static readonly defaultBaseURL = "https://fixture.example.com";

      constructor(config: Readonly<ProviderConfig>) {
        super(config, RichFixtureProvider);
      }

      async search(): Promise<SearchResult[]> {
        return [richResult];
      }
    }
    customProviderCleanups.push(register(RichFixtureProvider));

    const fetchMock = vi.fn(async (input: unknown) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== "https://api.exa.ai/search") throw new Error(`Unexpected request: ${url}`);
      return new Response(
        JSON.stringify({
          requestId: "rich-search",
          results: [{ id: "rich-result", ...richResult }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    resetDefaultClientForTests();

    try {
      const extension = captureExtension();
      const searchTool = extension.tools.get("web_search");
      const command = extension.commands.get("web");
      if (!searchTool || !command) throw new Error("Missing Pi search entrypoints");

      const execution: unknown = Reflect.apply(searchTool.execute.bind(searchTool), undefined, [
        "test-call",
        { query: "rich query", provider: providerName, favicon: true },
        undefined,
        undefined,
        undefined,
      ]);

      for (const field of [
        "Score: 0.93",
        "Published: 2026-09-02T12:00:00Z",
        "Author: Ada Example",
        "Image: https://example.com/image.png?",
        "Favicon: https://example.com/favicon.ico?",
        "Summary: Short provider summary",
        "Highlights: First highlight | Second highlight",
        'Metadata: {"relevance":"high","payload":"mmm',
        "Text: Full page text",
      ]) {
        await expect(execution).resolves.toHaveProperty(
          "content.0.text",
          expect.stringContaining(field),
        );
      }
      await expect(execution).resolves.toHaveProperty(
        "content.0.text",
        expect.stringMatching(
          new RegExp(`^\\[provider=${providerName}\\][^\\n]*\\n\\n[\\s\\S]{1,4000}$`),
        ),
      );
      await expect(execution).resolves.toHaveProperty(
        "content.0.text",
        expect.not.stringContaining("bad"),
      );
      await expect(execution).resolves.toHaveProperty("details.result.results.0.text", longText);

      const select = vi.fn(async () => undefined);
      await Reflect.apply(command.handler, undefined, [
        "rich query",
        {
          hasUI: true,
          ui: {
            input: vi.fn(),
            notify: vi.fn(),
            pasteToEditor: vi.fn(),
            select,
          },
        },
      ]);
      expect(select).toHaveBeenCalledWith("web (exa) - rich query", [
        expect.stringContaining("1. Rich result\n   https://example.com/rich - First highlight"),
      ]);
      expect(select).toHaveBeenCalledWith("web (exa) - rich query", [
        expect.not.stringContaining("Short provider summary"),
      ]);
      expect(select).toHaveBeenCalledWith("web (exa) - rich query", [
        expect.not.stringContaining("bad"),
      ]);
    } finally {
      if (previousKey === undefined) delete process.env.EXA_API_KEY;
      else process.env.EXA_API_KEY = previousKey;
      vi.unstubAllGlobals();
      resetDefaultClientForTests();
    }
  });

  it("accepts registered custom providers for each implemented capability", async () => {
    const providerName = `liveprovider${Math.random().toString(36).slice(2)}`;
    let receivedSearchOptions: SearchRequestOptions | undefined;
    class LiveProvider extends Provider {
      static readonly providerName = providerName;
      static readonly defaultBaseURL = "https://live.example.com";

      constructor(config: Readonly<ProviderConfig>) {
        super(config, LiveProvider);
      }

      async search(_query: string, options?: SearchRequestOptions): Promise<SearchResult[]> {
        receivedSearchOptions = options;
        return [{ url: "https://example.com", title: "Custom", snippet: "Search result" }];
      }

      async searchByImage() {
        return [
          {
            pageUrl: "https://example.com/page",
            imageUrl: "https://example.com/image.jpg",
            title: "Custom image",
            provider: providerName,
          },
        ];
      }

      async read(url: string) {
        return { url, content: "Custom page" };
      }
    }
    customProviderCleanups.push(register(LiveProvider));
    const tools = captureTools();
    const searchTool = tools.get("web_search");
    const imageTool = tools.get("web_image_search");
    const readTool = tools.get("web_read");
    if (!searchTool || !imageTool || !readTool) throw new Error("Missing web tools");

    const searchResult: unknown = Reflect.apply(searchTool.execute.bind(searchTool), undefined, [
      "search-call",
      { query: "custom query", provider: providerName, summary: true, fullText: true },
      undefined,
      undefined,
      undefined,
    ]);
    const imageResult: unknown = Reflect.apply(imageTool.execute.bind(imageTool), undefined, [
      "image-call",
      { url: "https://example.com/input.jpg", provider: providerName },
      undefined,
      undefined,
      undefined,
    ]);
    const readResult: unknown = Reflect.apply(readTool.execute.bind(readTool), undefined, [
      "read-call",
      { url: "https://example.com", provider: providerName },
      undefined,
      undefined,
      undefined,
    ]);
    const boundedReadResult: unknown = Reflect.apply(readTool.execute.bind(readTool), undefined, [
      "bounded-read-call",
      { url: "https://example.com", provider: providerName, maxChars: 3 },
      undefined,
      undefined,
      undefined,
    ]);

    await expect(searchResult).resolves.toMatchObject({
      details: { result: { provider: providerName, results: [{ title: "Custom" }] } },
    });
    expect(receivedSearchOptions).toMatchObject({ summary: true, fullText: true });
    await expect(imageResult).resolves.toMatchObject({
      details: { result: [{ provider: providerName, title: "Custom image" }] },
    });
    await expect(readResult).resolves.toMatchObject({
      details: {
        result: { provider: providerName, result: { content: "Custom page", truncated: false } },
      },
    });
    const bounded = (await boundedReadResult) as {
      readonly content: readonly { readonly text: string }[];
      readonly details: {
        readonly result: {
          readonly result: {
            readonly content: string;
            readonly truncated: boolean;
            readonly continuation?: string;
          };
        };
      };
    };
    expect(bounded.content[0]?.text).toMatch(/Cus[\s\S]*continuation=/u);
    expect(bounded.details.result).toMatchObject({ result: { content: "Cus", truncated: true } });
    expect(bounded.details.result.result.continuation).toBeTypeOf("string");
  });

  it("keeps links and images out of a read unless asked", async () => {
    const providerName = `linkedprovider${Math.random().toString(36).slice(2)}`;
    const page = {
      content: "Linked page",
      links: ["https://example.com/a"],
      images: ["https://example.com/hero.png"],
    };
    class LinkedProvider extends Provider {
      static readonly providerName = providerName;
      static readonly defaultBaseURL = "https://linked.example.com";

      constructor(config: Readonly<ProviderConfig>) {
        super(config, LinkedProvider);
      }

      async read(url: string) {
        return { url, ...page };
      }
    }
    customProviderCleanups.push(register(LinkedProvider));
    const readTool = captureTools().get("web_read");
    if (!readTool) throw new Error("web_read was not registered");
    const execute = (params: Readonly<Record<string, unknown>>) =>
      Reflect.apply(readTool.execute.bind(readTool), undefined, [
        "read-call",
        params,
        undefined,
        undefined,
        undefined,
      ]) as Promise<{
        readonly content: readonly { readonly text: string }[];
        readonly details: { readonly result: unknown };
      }>;

    const bounded = await execute({ url: "https://example.com", provider: providerName });
    const requested = await execute({
      url: "https://example.com",
      provider: providerName,
      links: true,
      images: true,
    });

    expect(bounded.details).toMatchObject({ result: { result: { content: "Linked page" } } });
    expect(bounded.details).not.toHaveProperty("result.result.links");
    expect(bounded.details).not.toHaveProperty("result.result.images");
    expect(bounded.content[0]?.text).not.toContain("Links");
    expect(requested.details).toMatchObject({
      result: { result: { links: page.links, images: page.images } },
    });
    expect(requested.content[0]?.text).toContain(
      "Linked page\n\nLinks (1):\n  https://example.com/a\n\nImages (1):\n  https://example.com/hero.png",
    );
  });

  it("counts providers whose results were deduplicated from an all search", async () => {
    const previousEnv = new Map<string, string | undefined>();
    for (const provider of builtinProviders) {
      const envVar = providerApiKeyEnvVar(provider);
      if (!envVar) continue;
      previousEnv.set(envVar, process.env[envVar]);
      delete process.env[envVar];
    }
    process.env.EXA_API_KEY = "test-exa";
    process.env.BRAVE_API_KEY = "test-brave";
    const fetchMock = vi.fn(async (input: unknown) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input instanceof Request
              ? input.url
              : "";
      if (url === "https://api.exa.ai/search") {
        return new Response(
          JSON.stringify({
            requestId: "request",
            results: [{ id: "exa-result", title: "Exa result", url: "https://example.com/same" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("https://api.search.brave.com/res/v1/web/search")) {
        return new Response(
          JSON.stringify({
            web: {
              results: [
                {
                  title: "Brave result",
                  url: "https://example.com/same",
                  description: "duplicate",
                  extra_snippets: [],
                  meta_url: { favicon: "" },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    resetDefaultClientForTests();

    try {
      const searchTool = captureTools().get("web_search");
      if (!searchTool) throw new Error("web_search was not registered");
      const execution: unknown = Reflect.apply(searchTool.execute.bind(searchTool), undefined, [
        "test-call",
        { query: "test query", provider: "all" },
        undefined,
        undefined,
        undefined,
      ]);

      await expect(execution).resolves.toHaveProperty("details.result.successfulProviders", [
        "exa",
        "brave",
      ]);
      await expect(execution).resolves.toHaveProperty(
        "content.0.text",
        expect.stringContaining("via 2 provider(s) [exa, brave]"),
      );
      await expect(execution).resolves.toHaveProperty("details.result.results.0.providers", [
        "exa",
        "brave",
      ]);
      await expect(execution).resolves.toHaveProperty("details.result.results.0.evidence", [
        expect.objectContaining({
          provider: "brave",
          title: "Brave result",
          snippet: "duplicate",
        }),
      ]);
      await expect(execution).resolves.toHaveProperty(
        "content.0.text",
        expect.stringMatching(
          /Providers: exa, brave[\s\S]*Evidence:\n1\. Brave result[\s\S]*Snippet: duplicate[\s\S]*Providers: brave/,
        ),
      );
      await expect(execution).resolves.toHaveProperty(
        "content.0.text",
        expect.not.stringMatching(/Exa result[\s\S]*Exa result/),
      );

      const searchMany = captureTools().get("web_search_many");
      if (!searchMany) throw new Error("web_search_many was not registered");
      const batchExecution: unknown = Reflect.apply(searchMany.execute, searchMany, [
        "test-batch-call",
        { queries: ["first query", "second query"], provider: "all" },
        undefined,
        undefined,
        undefined,
      ]);
      await expect(batchExecution).resolves.toHaveProperty(
        "content.0.text",
        expect.stringMatching(
          /\[1\] first query \[provider=all\]\n\n1\. Exa result[\s\S]*Providers: exa, brave[\s\S]*\[2\] second query \[provider=all\]\n\n1\. Exa result[\s\S]*Providers: exa, brave/,
        ),
      );
      await expect(batchExecution).resolves.toHaveProperty(
        "content.0.text",
        expect.not.stringMatching(/Exa result[\s\S]*Exa result[\s\S]*\[2\] second query/),
      );
    } finally {
      for (const [envVar, value] of previousEnv) {
        if (value === undefined) delete process.env[envVar];
        else process.env[envVar] = value;
      }
      vi.unstubAllGlobals();
      resetDefaultClientForTests();
    }
  });

  it("falls past 402 when the search provider is automatic", async () => {
    const previousExaKey = process.env.EXA_API_KEY;
    const previousBraveKey = process.env.BRAVE_API_KEY;
    process.env.EXA_API_KEY = "test-exa";
    process.env.BRAVE_API_KEY = "test-brave";
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: unknown) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input instanceof Request
              ? input.url
              : "";
      requestedUrls.push(url);
      if (url === "https://api.exa.ai/search") {
        return new Response(JSON.stringify({ error: "Payment required" }), {
          status: 402,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.startsWith("https://api.search.brave.com/res/v1/web/search")) {
        return new Response(
          JSON.stringify({
            query: { more_results_available: true },
            web: {
              results: [
                {
                  title: "Brave Result",
                  url: "https://brave.example.com",
                  description: "Fallback result",
                  extra_snippets: [],
                  meta_url: { favicon: "" },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    resetDefaultClientForTests();

    try {
      const searchTool = captureTools().get("web_search");
      if (!searchTool) throw new Error("web_search was not registered");
      const execution: unknown = Reflect.apply(searchTool.execute.bind(searchTool), undefined, [
        "test-call",
        { query: "test query", includeDomains: ["example.com"] },
        undefined,
        undefined,
        undefined,
      ]);

      await expect(execution).resolves.toHaveProperty("details.result.provider", "brave");
      await expect(execution).resolves.toHaveProperty(
        "details.result.results.0.url",
        "https://brave.example.com",
      );
      await expect(execution).resolves.toHaveProperty(
        "content.0.text",
        expect.stringContaining("[provider=brave]"),
      );
      await expect(execution).resolves.toHaveProperty(
        "content.0.text",
        expect.stringContaining("[ignored=includeDomains]"),
      );
      await expect(execution).resolves.toHaveProperty("details.result.ignoredFilters", [
        "includeDomains",
      ]);
      await expect(execution).resolves.toHaveProperty("details.result.attempts", ["exa", "brave"]);
      await expect(execution).resolves.toHaveProperty("details.result.pagination.status", "next");
      await expect(execution).resolves.toHaveProperty(
        "content.0.text",
        expect.stringContaining("Continuation (next):"),
      );
      await expect(execution).resolves.toHaveProperty("details.result.failures.0", {
        provider: "exa",
        error: 'HTTP 402: https://api.exa.ai/search: {"error":"Payment required"}',
      });
      const searchUrls = requestedUrls.filter((url) => !url.startsWith("http://localhost:8080"));
      expect(searchUrls).toHaveLength(2);
      expect(searchUrls[0]).toBe("https://api.exa.ai/search");
      expect(searchUrls[1]).toContain("https://api.search.brave.com/res/v1/web/search");
    } finally {
      if (previousExaKey === undefined) delete process.env.EXA_API_KEY;
      else process.env.EXA_API_KEY = previousExaKey;
      if (previousBraveKey === undefined) delete process.env.BRAVE_API_KEY;
      else process.env.BRAVE_API_KEY = previousBraveKey;
      vi.unstubAllGlobals();
      resetDefaultClientForTests();
    }
  });

  it("reports the loaded build and process start through web_providers", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("unreachable")));

    try {
      const providersTool = captureTools().get("web_providers");
      if (!providersTool) throw new Error("web_providers was not registered");
      const execution: unknown = Reflect.apply(
        providersTool.execute.bind(providersTool),
        undefined,
        ["test-call", {}, undefined, undefined, undefined],
      );

      const result = (await execution) as {
        readonly content: readonly { readonly text: string }[];
        readonly details: {
          readonly result: {
            readonly runtime: { readonly buildId: string; readonly processStartedAt: string };
            readonly packageCapabilities: Readonly<Record<string, unknown>>;
            readonly providers: readonly ProviderStatus[];
          };
        };
      };
      expect(result.details.result.runtime.buildId).toMatch(/^[a-f0-9]{12}$/);
      expect(result.details.result.runtime.processStartedAt).toBe(
        new Date(performance.timeOrigin).toISOString(),
      );
      expect(result.content[0]?.text).toMatch(/^web \S+ build [a-f0-9]{12}, started /);
      expect(result.content[0]?.text).toContain(
        "search continuation=continuation (single-provider-query); portable read content: maxChars defaults to 20000, max 200000; continuation=continuation",
      );
      expect(result.content[0]?.text).toContain(
        "jina (JINA_API_KEY) operations=search,read filters=includeDomains,category",
      );
      expect(result.details.result.packageCapabilities).toMatchObject({
        search: {
          continuation: {
            option: "continuation",
            opaque: true,
            maximum: 4_096,
            providerStateMaximum: 2_048,
            scope: "single-provider-query",
          },
        },
        read: {
          outputLimit: { option: "maxChars", agentDefault: 20_000, agentMaximum: 200_000 },
          continuation: { option: "continuation", opaque: true },
        },
      });

      const jina = result.details.result.providers.find((provider) => provider.name === "jina");
      expect(jina).toMatchObject({
        searchFilters: ["includeDomains", "category"],
        searchCategories: ["web", "images", "news"],
      });
      expect(jina?.capabilities.search).toMatchObject({
        supported: true,
        resultLimit: { default: 10, maximum: 20 },
      });
      expect(jina?.capabilities.searchImage).toEqual({ supported: false });
      expect(jina?.capabilities.read.supported).toBe(true);
      expect(jina?.capabilities.read.options).toEqual(
        expect.arrayContaining(["format", "maxTokens", "timeout"]),
      );
    } finally {
      vi.unstubAllGlobals();
      resetDefaultClientForTests();
    }
  });

  it("keeps the no-provider command failure at warning severity", async () => {
    const previousEnv = new Map<string, string | undefined>();
    for (const provider of builtinProviders) {
      const envVar = providerApiKeyEnvVar(provider);
      if (!envVar) continue;
      previousEnv.set(envVar, process.env[envVar]);
      delete process.env[envVar];
    }
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("unreachable")));

    try {
      const command = captureExtension().commands.get("web");
      if (!command) throw new Error("web command was not registered");
      const notify = vi.fn();
      const execution: unknown = Reflect.apply(command.handler, undefined, [
        "test query",
        {
          hasUI: true,
          ui: {
            input: vi.fn(),
            notify,
            pasteToEditor: vi.fn(),
            select: vi.fn(),
          },
        },
      ]);

      await expect(execution).resolves.toBeUndefined();
      expect(notify).toHaveBeenCalledOnce();
      expect(notify).toHaveBeenCalledWith(
        expect.stringContaining("No reachable web providers."),
        "warning",
      );
    } finally {
      for (const [envVar, value] of previousEnv) {
        if (value === undefined) delete process.env[envVar];
        else process.env[envVar] = value;
      }
      vi.unstubAllGlobals();
      resetDefaultClientForTests();
    }
  });

  it("reports the effective reader after automatic fallback", async () => {
    const previousContextKey = process.env.CONTEXT_DEV_API_KEY;
    process.env.CONTEXT_DEV_API_KEY = "test-key";
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      requestedUrls.push(url);
      if (url.startsWith("https://r.jina.ai/")) {
        return new Response(JSON.stringify({ error: "Payment required" }), {
          status: 402,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.startsWith("https://api.context.dev/")) {
        return new Response(
          JSON.stringify({
            success: true,
            markdown: "Fallback content",
            url: "https://example.com",
            metadata: {
              sourceUrl: "https://example.com",
              finalUrl: "https://example.com",
              title: "Fallback result",
            },
            cache_metadata: {},
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    resetDefaultClientForTests();

    try {
      const readTool = captureTools().get("web_read");
      if (!readTool) throw new Error("web_read was not registered");
      const execution: unknown = Reflect.apply(readTool.execute.bind(readTool), undefined, [
        "test-call",
        { url: "https://example.com", provider: "auto" },
        undefined,
        undefined,
        undefined,
      ]);

      await expect(execution).resolves.toMatchObject({
        content: [
          {
            text: '[provider=context requested=auto] read https://example.com\nTried: jina, context\n  jina failed: HTTP 402: https://r.jina.ai/https%3A%2F%2Fexample.com: {"error":"Payment required"}\n\nFallback result\n   https://example.com\n\nFallback content',
          },
        ],
        details: {
          result: {
            requestedProvider: "auto",
            provider: "context",
            attempts: ["jina", "context"],
            failures: [
              {
                provider: "jina",
                error:
                  'HTTP 402: https://r.jina.ai/https%3A%2F%2Fexample.com: {"error":"Payment required"}',
              },
            ],
            result: { content: "Fallback content" },
          },
        },
      });

      const readMany = captureTools().get("web_read_many");
      if (!readMany) throw new Error("web_read_many was not registered");
      const batchExecution: unknown = Reflect.apply(readMany.execute, readMany, [
        "test-batch-call",
        { urls: ["https://example.com"] },
        undefined,
        undefined,
        undefined,
      ]);
      await expect(batchExecution).resolves.toHaveProperty(
        "content.0.text",
        expect.stringContaining("[1] https://example.com [provider=context requested=auto]"),
      );
      await expect(batchExecution).resolves.toMatchObject({
        details: { result: [{ attempts: ["context"], failures: [], skipped: ["jina"] }] },
      });
      expect(requestedUrls).toEqual([
        "https://r.jina.ai/https%3A%2F%2Fexample.com",
        "https://api.context.dev/v1/web/scrape/markdown?url=https%3A%2F%2Fexample.com",
        "https://api.context.dev/v1/web/scrape/markdown?url=https%3A%2F%2Fexample.com",
      ]);
    } finally {
      if (previousContextKey === undefined) delete process.env.CONTEXT_DEV_API_KEY;
      else process.env.CONTEXT_DEV_API_KEY = previousContextKey;
      vi.unstubAllGlobals();
      resetDefaultClientForTests();
    }
  });
  it("takes blank optional strings as unset", async () => {
    const providerName = `blankprovider${Math.random().toString(36).slice(2)}`;
    class BlankProvider extends Provider {
      static readonly providerName = providerName;
      static readonly defaultBaseURL = "https://blank.example.com";

      constructor(config: Readonly<ProviderConfig>) {
        super(config, BlankProvider);
      }

      async search(): Promise<SearchResult[]> {
        return [{ url: "https://example.com", title: "Blank", snippet: "Blank" }];
      }

      async read(url: string) {
        return { url, content: "Blank page" };
      }
    }
    customProviderCleanups.push(register(BlankProvider));
    const tools = captureTools();
    const searchTool = tools.get("web_search_many");
    const readTool = tools.get("web_read_many");
    if (!searchTool || !readTool) throw new Error("web tools were not registered");
    const run = (tool: CapturedTool, params: Readonly<Record<string, unknown>>) =>
      Reflect.apply(tool.execute.bind(tool), undefined, [
        "blank-call",
        params,
        undefined,
        undefined,
        undefined,
      ]) as Promise<{ readonly details: Readonly<Record<string, unknown>> }>;

    const search = await run(searchTool, {
      queries: ["first", "second"],
      provider: providerName,
      category: "",
      startPublishedDate: "",
    });
    const read = await run(readTool, {
      urls: ["https://example.com/a", "https://example.com/b"],
      provider: providerName,
      format: "",
      targetSelector: "",
    });

    expect(search.details.result).toMatchObject([{ query: "first" }, { query: "second" }]);
    expect(read.details.result).toMatchObject([
      { url: "https://example.com/a" },
      { url: "https://example.com/b" },
    ]);
  });

  it("rejects lists on single tools before calling a provider and keeps plain text intact", async () => {
    const providerName = `listprovider${Math.random().toString(36).slice(2)}`;
    const queries: string[] = [];
    const urls: string[] = [];
    class ListProvider extends Provider {
      static readonly providerName = providerName;
      static readonly defaultBaseURL = "https://list.example.com";

      constructor(config: Readonly<ProviderConfig>) {
        super(config, ListProvider);
      }

      async search(query: string): Promise<SearchResult[]> {
        queries.push(query);
        return [{ url: `https://example.com/${queries.length}`, title: query, snippet: query }];
      }

      async read(url: string) {
        urls.push(url);
        return { url, content: `Read ${url}` };
      }
    }
    customProviderCleanups.push(register(ListProvider));
    const tools = captureTools();
    const searchTool = tools.get("web_search");
    const readTool = tools.get("web_read");
    if (!searchTool || !readTool) throw new Error("web tools were not registered");
    const run = (tool: CapturedTool, params: Readonly<Record<string, unknown>>) =>
      Reflect.apply(tool.execute.bind(tool), undefined, [
        "list-call",
        params,
        undefined,
        undefined,
        undefined,
      ]) as Promise<{ readonly details: Readonly<Record<string, unknown>> }>;
    const tenQueries = Array.from({ length: 10 }, (_, index) => `query ${index + 1}`);
    const pages = ["https://example.com/a", "https://example.com/b"];
    for (const query of [tenQueries, JSON.stringify(tenQueries)]) {
      await expect(run(searchTool, { query, provider: providerName })).rejects.toThrow(/query/i);
    }
    for (const url of [pages, ` ${JSON.stringify(pages)} `]) {
      await expect(run(readTool, { url, provider: providerName })).rejects.toThrow(/url/i);
    }
    expect(queries).toEqual([]);
    expect(urls).toEqual([]);

    const literal = await run(searchTool, { query: "[draft] notes", provider: providerName });
    expect(literal.details.result).toMatchObject({ provider: providerName });
    expect(queries).toEqual(["[draft] notes"]);

    const searchMany = tools.get("web_search_many");
    const readMany = tools.get("web_read_many");
    if (!searchMany || !readMany) throw new Error("Missing batch tools");
    const search = await run(searchMany, { queries: tenQueries, provider: providerName });
    const read = await run(readMany, { urls: pages, provider: providerName });
    expect(search.details.result).toMatchObject(tenQueries.map((query) => ({ query })));
    expect(read.details.result).toMatchObject(pages.map((url) => ({ url })));
    expect(urls).toEqual(pages);
    expect(queries).toHaveLength(11);
    expect(new Set(queries)).toEqual(new Set([...tenQueries, "[draft] notes"]));
  });
});

describe("Pi host loader", () => {
  it("reads every URL of a batch that lands on one reader", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const page = decodeURIComponent(url.replace("https://r.jina.ai/", ""));
      return Response.json({
        code: 200,
        status: 20000,
        data: { url: page, content: `Read ${page}` },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const readTool = (await registerThroughHostLoader()).get("web_read_many");
      if (!readTool) throw new Error("web_read_many was not registered");
      const urls = ["https://example.com/a", "https://example.com/b", "https://example.com/c"];
      const result = (await Reflect.apply(readTool.execute.bind(readTool), undefined, [
        "host-batch-call",
        { urls, provider: "jina" },
        undefined,
        undefined,
        undefined,
      ])) as { readonly content: readonly { readonly text: string }[] };

      const text = result.content[0]?.text ?? "";
      expect(text).not.toContain("Error");
      for (const url of urls) expect(text).toContain(`Read ${url}`);
      expect(fetchMock).toHaveBeenCalledTimes(urls.length);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);
});

/**
 * Registers the tools the way a bundled Pi does: through jiti with the module cache off and native
 * imports disabled, so overlapping imports of one module evaluate it once per importer.
 * @returns {Promise<Map<string, CapturedTool>>} The tools the extension registered.
 */
async function registerThroughHostLoader(): Promise<Map<string, CapturedTool>> {
  const jiti = createJiti(import.meta.url, { moduleCache: false, tryNative: false });
  const extension = (await jiti.import(
    fileURLToPath(new URL("../../extensions/pi/web.ts", import.meta.url)),
    { default: true },
  )) as typeof webExtension;
  const tools = new Map<string, CapturedTool>();
  await Reflect.apply(extension, undefined, [
    {
      registerTool(tool: CapturedTool) {
        tools.set(tool.name, tool);
      },
      registerCommand() {},
    },
  ]);
  return tools;
}

async function initializeExtension(): Promise<{
  readonly tools: Map<string, CapturedTool>;
  readonly commands: Map<string, CapturedCommand>;
}> {
  const tools = new Map<string, CapturedTool>();
  const commands = new Map<string, CapturedCommand>();
  await Reflect.apply(webExtension, undefined, [
    {
      registerTool(tool: CapturedTool) {
        tools.set(tool.name, tool);
      },
      registerCommand(name: string, command: CapturedCommand) {
        commands.set(name, command);
      },
    },
  ]);
  return { tools, commands };
}

function captureExtension(): CapturedExtension {
  if (!initialExtension) throw new Error("Pi extension test setup did not run");
  return initialExtension;
}

function captureTools(): Map<string, CapturedTool> {
  return captureExtension().tools;
}

function renderedText(component: unknown, width = 240): string {
  return (component as { render(viewportWidth: number): readonly string[] })
    .render(width)
    .join("\n");
}
