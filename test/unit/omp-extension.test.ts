import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TSchema } from "typebox";
import { Value } from "typebox/value";
import type { ExtensionAPI, Theme, ToolDefinition } from "@oh-my-pi/pi-coding-agent";
import stringWidth from "string-width";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import webOmpExtension from "../../extensions/omp/web.ts";
import { resetDefaultClientForTests } from "../../src/core/client.ts";
import { completedEvents, sse } from "../fixtures/codex.ts";
import { builtinProviders, providerApiKeyEnvVar } from "../../src/core/providers.ts";
import { Provider, register } from "../../src/index.ts";
import type { ProviderStatus } from "../../src/index.ts";
import type { ProviderConfig, SearchRequestOptions, SearchResult } from "../../src/core/types.ts";

type OmpTool = {
  readonly name: ToolDefinition["name"];
  readonly approval: ToolDefinition["approval"];
  readonly parameters: ToolDefinition["parameters"];
  readonly execute: ToolDefinition["execute"];
  readonly renderCall: ToolDefinition["renderCall"];
  readonly renderResult: ToolDefinition["renderResult"];
};

const theme = {} as unknown as Theme;

/** OMP's `Text` as the adapter draws its own lines with it; the web renderers replace both. */
class TextDouble {
  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  render(): string[] {
    return [this.text];
  }
}
const customProviderCleanups: Array<() => void> = [];

async function initializeOmpExtension(): Promise<{
  readonly label: string;
  readonly tools: Map<string, OmpTool>;
}> {
  let label = "";
  const tools = new Map<string, OmpTool>();
  const host = {
    typebox: { Type: { Unsafe: (schema: unknown) => schema } },
    pi: { Text: TextDouble },
    setLabel(value: string) {
      label = value;
    },
    registerTool(tool: unknown) {
      const captured = tool as OmpTool;
      tools.set(captured.name, captured);
    },
  } as unknown as ExtensionAPI;

  await webOmpExtension(host);
  return { label, tools };
}

const initialOmpExtension = await initializeOmpExtension();

function captureOmpExtension(): {
  readonly label: string;
  readonly tools: Map<string, OmpTool>;
} {
  return initialOmpExtension;
}

function requiredTool(tools: Readonly<{ get: (name: string) => unknown }>, name: string): OmpTool {
  const tool = tools.get(name) as OmpTool | undefined;
  if (!tool) throw new Error(`Missing OMP tool: ${name}`);
  return tool;
}

function renderedText(component: unknown, width = 240): string {
  return (component as { render(viewportWidth: number): readonly string[] })
    .render(width)
    .join("\n");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const unregister of customProviderCleanups.splice(0).reverse()) unregister();
  resetDefaultClientForTests();
});

describe("OMP extension", () => {
  it("types against checkout source instead of the self package", () => {
    expect(
      readFileSync(new URL("../../extensions/omp/web.ts", import.meta.url), "utf8"),
    ).not.toMatch(/(?:from|import\()\s*["']@agntn\/web["']/u);
  });

  it("ships the extension manifest and registers the complete read surface", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as {
      omp: { extensions: string[] };
      files: string[];
    };
    const { label, tools } = captureOmpExtension();

    expect(manifest.omp.extensions).toEqual(["./extensions/omp/web.ts"]);
    expect(manifest.files).toContain("extensions/omp");
    expect(manifest.files).toContain("src/tui.ts");
    expect(label).toBe("Web");
    expect([...tools.keys()]).toEqual([
      "web_search",
      "web_image_search",
      "web_read",
      "web_reveal",
      "web_providers",
      "web_search_many",
      "web_read_many",
    ]);
    for (const tool of tools.values()) {
      expect(tool.approval).toBe("read");
      expect(tool.renderCall).toBeTypeOf("function");
      expect(tool.renderResult).toBeTypeOf("function");
    }
  });

  it("renders progress and structured result summaries without repeating the title", () => {
    const search = requiredTool(captureOmpExtension().tools, "web_search");
    if (!search.renderCall || !search.renderResult) throw new Error("Missing OMP renderers");

    const call = search.renderCall(
      { query: "first", provider: "all", maxResults: 8 },
      { expanded: false, isPartial: true, spinnerFrame: 2 },
      theme,
    );
    const result = search.renderResult(
      {
        content: [{ type: "text", text: "result" }],
        details: {
          mode: "all",
          count: 14,
          results: [],
          successfulProviders: ["brave", "jina"],
          errors: [{ provider: "exa", error: "down" }],
        },
      },
      { expanded: false, isPartial: false },
      theme,
    );

    expect(renderedText(call)).toBe("⠹ ⌕ Web Search first all · top 8");
    expect(renderedText(result)).toBe("✓ found 14 results · 2 providers · 1 provider error");
    expect(renderedText(result)).not.toContain("Web Search");
  });

  it.each([
    {
      name: "web_search_many",
      args: { queries: ["first", "second"], provider: "all", maxResults: 8 },
      row: "⠹ ⌕ Search Queries 2 queries all · top 8",
      activity: "Searching",
      summary: "! 1 of 2 queries failed",
    },
    {
      name: "web_read_many",
      args: { urls: ["https://example.com/a", "https://example.com/b"], format: "markdown" },
      row: "⠹ ↗ Read Pages 2 pages markdown",
      activity: "Reading",
      summary: "! 1 of 2 pages failed",
    },
  ])("renders $name with item counts and progress", ({ name, args, row, activity, summary }) => {
    const tool = requiredTool(captureOmpExtension().tools, name);
    if (!tool.renderCall || !tool.renderResult) throw new Error("Missing OMP renderers");
    const options = { expanded: false, isPartial: true, spinnerFrame: 2 };
    const call = tool.renderCall(args, options, theme);
    const partial = tool.renderResult({ content: [], details: {} }, options, theme);
    const result = tool.renderResult(
      {
        content: [{ type: "text", text: "界".repeat(80) }],
        details: { result: [{ provider: "exa" }, { error: "down" }] },
      },
      { expanded: true, isPartial: false },
      theme,
    );

    expect(renderedText(call)).toBe(row);
    expect(renderedText(partial)).toBe(`⠹ ${activity}`);
    expect(renderedText(result).split("\n")[0]).toBe(summary);
    const narrow = renderedText(result, 24).split("\n");
    expect(narrow).toHaveLength(2);
    for (const line of narrow) expect(stringWidth(line)).toBeLessThanOrEqual(24);
  });

  it("does not claim to have read a page when every URL failed", () => {
    const tool = requiredTool(captureOmpExtension().tools, "web_read_many");
    if (!tool.renderResult) throw new Error("Missing OMP result renderer");
    const result = tool.renderResult(
      { content: [], details: { result: [{ url: "https://example.com", error: "timeout" }] } },
      { expanded: false, isPartial: false },
      theme,
    );
    expect(renderedText(result)).toBe("✗ 1 page failed");
  });

  it("bounds expanded output and removes terminal control sequences", () => {
    const read = requiredTool(captureOmpExtension().tools, "web_read");
    if (!read.renderCall || !read.renderResult) throw new Error("Missing OMP renderers");
    const hostileUrl = "https://example.com/\u001B]0;bad\u0007page";
    const longBody = Array.from(
      { length: 20 },
      (_, index) => `line ${index} ${"x".repeat(220)}`,
    ).join("\n");

    const call = read.renderCall(
      { url: hostileUrl, provider: "auto", format: "markdown" },
      { expanded: false, isPartial: true },
      theme,
    );
    const details = {
      mode: "read",
      provider: "auto",
      effectiveProvider: "context",
      attempts: ["jina", "context"],
      result: { content: longBody },
    };
    const result = read.renderResult(
      {
        content: [{ type: "text", text: JSON.stringify(details) }],
        details,
      },
      { expanded: true, isPartial: false },
      theme,
    );
    const output = renderedText(result);

    expect(renderedText(call)).not.toMatch(/\p{Cc}/u);
    expect(renderedText(call)).not.toContain("bad");
    expect(renderedText(call, 80).split("\n")).toHaveLength(1);
    expect(stringWidth(renderedText(call, 80))).toBeLessThanOrEqual(80);
    expect(output.split("\n")).toHaveLength(12);
    expect(output).toContain("context · 4,569 chars · 2 attempts");
    expect(output).toContain("… preview truncated");
    expect(Math.max(...output.split("\n").map((line) => stringWidth(line)))).toBeLessThanOrEqual(
      182,
    );
    const narrowOutput = renderedText(result, 80);
    expect(narrowOutput.split("\n")).toHaveLength(12);
    expect(
      Math.max(...narrowOutput.split("\n").map((line) => stringWidth(line))),
    ).toBeLessThanOrEqual(80);

    const wideBody = "界".repeat(300);
    const wideOutput = renderedText(
      read.renderResult(
        {
          content: [{ type: "text", text: JSON.stringify({ result: { content: wideBody } }) }],
          details: { mode: "read", result: { content: wideBody } },
        },
        { expanded: true, isPartial: false },
        theme,
      ),
    );
    expect(
      Math.max(...wideOutput.split("\n").map((line) => stringWidth(line))),
    ).toBeLessThanOrEqual(182);
  });

  it("executes Codex search through the registered OMP tool and renders its results", async () => {
    vi.stubEnv("OPENAI_CODEX_ACCESS_TOKEN", "test-token");
    vi.stubEnv("OPENAI_CODEX_ACCOUNT_ID", "test-account");
    vi.stubGlobal("fetch", async () => sse(completedEvents()));
    try {
      const search = requiredTool(captureOmpExtension().tools, "web_search");
      const result: unknown = await Reflect.apply(search.execute, search, [
        "codex-test",
        {
          query: "public query",
          provider: "openai-codex",
          summary: true,
        },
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
      if (!search.renderResult) throw new Error("Missing result renderer");
      const rendered: unknown = Reflect.apply(search.renderResult, search, [
        result,
        { expanded: false, isPartial: false },
        theme,
      ]);
      expect(renderedText(rendered)).toContain("found 2 results");
    } finally {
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
    let resolutions = 0;
    vi.stubGlobal("fetch", async () => sse(completedEvents()));
    try {
      const search = requiredTool(captureOmpExtension().tools, "web_search");
      const ctx = {
        modelRegistry: {
          authStorage: {
            hasOAuth: () => true,
            getOAuthAccess: async () => {
              resolutions += 1;
              return { accessToken: "native-test-token", accountId: "native-test-account" };
            },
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
      expect(resolutions).toBe(1);
      expect(result).toMatchObject({
        details: { result: { provider: "openai-codex", results: [{}, {}] } },
      });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("rejects schema and executor boundary violations", async () => {
    const search = requiredTool(captureOmpExtension().tools, "web_search");
    const read = requiredTool(captureOmpExtension().tools, "web_read");
    const searchSchema = search.parameters as unknown as TSchema;

    expect(Value.Check(searchSchema, { query: "valid", maxResults: 5 })).toBe(true);
    expect(Value.Check(searchSchema, { query: "valid", continuation: "opaque-token" })).toBe(true);
    expect(Value.Check(searchSchema, { query: "valid", continuation: "x".repeat(4097) })).toBe(
      false,
    );
    expect(Value.Check(searchSchema, { query: "valid", maxResults: 5.5 })).toBe(false);
    expect(Value.Check(searchSchema, { query: ["first", "second"] })).toBe(false);
    const { tools } = captureOmpExtension();
    for (const [name, key, value] of [
      ["web_search_many", "queries", "first"],
      ["web_read_many", "urls", "https://example.com"],
    ] as const) {
      const tool = requiredTool(tools, name);
      const schema = tool.parameters as unknown as TSchema;
      expect(Value.Check(schema, { [key]: [value] })).toBe(true);
      expect(Value.Check(schema, { [key]: value })).toBe(false);
      expect(Value.Check(schema, { [key]: [] })).toBe(false);
      expect(Value.Check(schema, { [key]: Array.from({ length: 11 }, () => value) })).toBe(false);
      const withToken = { [key]: [value], continuation: "opaque-token" };
      expect(Value.Check(schema, withToken)).toBe(false);
      await expect(
        tool.execute("call-many", withToken, undefined, undefined, {} as never),
      ).rejects.toThrow("Invalid arguments");
    }

    await expect(
      search.execute(
        "call-search",
        { query: ["first", "second"] },
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toThrow("Invalid arguments at /query");

    await expect(
      read.execute(
        "call-1",
        { url: "https://example.com", format: "pdf" },
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toThrow("Invalid arguments at /format");
  });

  it("forwards the host cancellation signal through every network tool", async () => {
    const providerName = `ompsignalprovider${Math.random().toString(36).slice(2)}`;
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
    const tools = captureOmpExtension().tools;
    const search = requiredTool(tools, "web_search");
    const image = requiredTool(tools, "web_image_search");
    const read = requiredTool(tools, "web_read");
    const signal = new AbortController().signal;

    for (const [tool, params] of [
      [search, { query: "test", provider: providerName }],
      [image, { url: "https://example.com/image.jpg", provider: providerName }],
      [read, { url: "https://example.com", provider: providerName }],
      [requiredTool(tools, "web_search_many"), { queries: ["test"], provider: providerName }],
      [
        requiredTool(tools, "web_read_many"),
        { urls: ["https://example.com"], provider: providerName },
      ],
    ] as const) {
      await tool.execute("signal-call", params, signal, undefined, {} as never);
    }

    expect(receivedSignals).toEqual([signal, signal, signal, signal, signal]);
  });

  it("gives up after timeoutSeconds through web_search and web_read", async () => {
    vi.useFakeTimers();
    const providerName = `omptimeoutprovider${Math.random().toString(36).slice(2)}`;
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
    const tools = captureOmpExtension().tools;
    const search = requiredTool(tools, "web_search");
    const read = requiredTool(tools, "web_read");
    const searchSchema = search.parameters as unknown as TSchema;
    const readSchema = read.parameters as unknown as TSchema;
    expect(Value.Check(searchSchema, { query: "valid", timeoutSeconds: 30 })).toBe(true);
    expect(Value.Check(searchSchema, { query: "valid", timeoutSeconds: 0 })).toBe(false);
    expect(Value.Check(readSchema, { url: "https://example.com", timeoutSeconds: 3_600 })).toBe(
      true,
    );
    expect(Value.Check(readSchema, { url: "https://example.com", timeoutSeconds: 3_601 })).toBe(
      false,
    );

    const pendingSearch = expect(
      search.execute(
        "timeout-call",
        { query: "test", provider: providerName, timeoutSeconds: 1 },
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    const pendingRead = expect(
      read.execute(
        "timeout-call",
        { url: "https://example.com", provider: providerName, timeoutSeconds: 1 },
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toMatchObject({ name: "TimeoutError" });

    await vi.advanceTimersByTimeAsync(1_000);
    await pendingSearch;
    await pendingRead;
  });

  it("keeps detailed search metadata in OMP results", async () => {
    const previousKey = process.env.FIRECRAWL_API_KEY;
    process.env.FIRECRAWL_API_KEY = "test-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              success: true,
              id: "omp-request",
              creditsUsed: 2,
              data: { web: [] },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );
    resetDefaultClientForTests();

    try {
      const search = requiredTool(captureOmpExtension().tools, "web_search");
      const result = await search.execute(
        "call-metadata",
        { query: "test query", provider: "firecrawl" },
        undefined,
        undefined,
        {} as never,
      );

      expect(result.details).toMatchObject({
        result: { provider: "firecrawl", metadata: { id: "omp-request", creditsUsed: 2 } },
      });
      expect(result.content[0]).toMatchObject({ type: "text" });
      expect(
        result.content[0]?.type === "text" && "text" in result.content[0]
          ? result.content[0].text
          : "",
      ).toContain('Provider metadata: {"id":"omp-request","creditsUsed":2}');
    } finally {
      if (previousKey === undefined) delete process.env.FIRECRAWL_API_KEY;
      else process.env.FIRECRAWL_API_KEY = previousKey;
      vi.unstubAllGlobals();
      resetDefaultClientForTests();
    }
  });

  it("continues a Brave search through the OMP tool", async () => {
    const previousKey = process.env.BRAVE_API_KEY;
    process.env.BRAVE_API_KEY = "test-key";
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = input instanceof Request ? input.url : String(input);
        requestedUrls.push(url);
        return new Response(
          JSON.stringify({
            query: { more_results_available: requestedUrls.length === 1 },
            web: { results: [] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );
    resetDefaultClientForTests();

    try {
      const search = requiredTool(captureOmpExtension().tools, "web_search");
      const first = await search.execute(
        "call-page-one",
        { query: "test query", provider: "brave", maxResults: 1 },
        undefined,
        undefined,
        {} as never,
      );
      const firstDetails = (
        first.details as {
          readonly result: {
            readonly pagination: { readonly status: string; readonly continuation?: string };
          };
        }
      ).result;
      if (firstDetails.pagination.continuation === undefined) {
        throw new Error("missing continuation");
      }
      const second = await search.execute(
        "call-page-two",
        {
          query: "test query",
          provider: "brave",
          maxResults: 1,
          continuation: firstDetails.pagination.continuation,
        },
        undefined,
        undefined,
        {} as never,
      );

      expect(firstDetails.pagination.status).toBe("next");
      expect(new URL(requestedUrls[1]).searchParams.get("offset")).toBe("1");
      expect(second.details).toMatchObject({ result: { pagination: { status: "end" } } });
    } finally {
      if (previousKey === undefined) delete process.env.BRAVE_API_KEY;
      else process.env.BRAVE_API_KEY = previousKey;
      vi.unstubAllGlobals();
      resetDefaultClientForTests();
    }
  });

  it("accepts registered custom providers for each implemented capability", async () => {
    const providerName = `ompprovider${Math.random().toString(36).slice(2)}`;
    let receivedSearchOptions: SearchRequestOptions | undefined;
    class OmpProvider extends Provider {
      static readonly providerName = providerName;
      static readonly defaultBaseURL = "https://omp.example.com";

      constructor(config: Readonly<ProviderConfig>) {
        super(config, OmpProvider);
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
    customProviderCleanups.push(register(OmpProvider));
    const { tools } = captureOmpExtension();

    const searchResult = await requiredTool(tools, "web_search").execute(
      "search-call",
      { query: "custom query", provider: providerName, summary: true, fullText: true },
      undefined,
      undefined,
      {} as never,
    );
    const imageResult = await requiredTool(tools, "web_image_search").execute(
      "image-call",
      { url: "https://example.com/input.jpg", provider: providerName },
      undefined,
      undefined,
      {} as never,
    );
    const readResult = await requiredTool(tools, "web_read").execute(
      "read-call",
      { url: "https://example.com", provider: providerName },
      undefined,
      undefined,
      {} as never,
    );

    expect(searchResult.details).toMatchObject({
      result: { provider: providerName, results: [{ title: "Custom" }] },
    });
    expect(receivedSearchOptions).toMatchObject({ summary: true, fullText: true });
    expect(imageResult.details).toMatchObject({
      result: [{ provider: providerName, title: "Custom image" }],
    });
    expect(readResult.details).toMatchObject({
      result: { provider: providerName, result: { content: "Custom page", truncated: false } },
    });
  });

  it("keeps favicons out of a search unless asked", async () => {
    const providerName = `ompicon${Math.random().toString(36).slice(2)}`;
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
    const search = requiredTool(captureOmpExtension().tools, "web_search");

    const lean = await search.execute(
      "search-call",
      { query: "plain query", provider: providerName },
      undefined,
      undefined,
      {} as never,
    );
    const requested = await search.execute(
      "search-call",
      { query: "plain query", provider: providerName, favicon: true },
      undefined,
      undefined,
      {} as never,
    );

    expect(lean.details).toMatchObject({
      result: { provider: providerName, results: [{ title: "Plain" }] },
    });
    expect(lean.details).not.toHaveProperty("result.results.0.favicon");
    expect(JSON.stringify(lean.content)).not.toContain("favicon");
    expect(requested.details).toMatchObject({ result: { results: [{ favicon }] } });
  });

  it("sends each fanout provider record to the model once", async () => {
    for (const provider of builtinProviders) {
      const envVar = providerApiKeyEnvVar(provider);
      if (envVar) vi.stubEnv(envVar, undefined);
    }
    vi.stubEnv("EXA_API_KEY", "test-exa");
    vi.stubEnv("BRAVE_API_KEY", "test-brave");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url === "https://api.exa.ai/search") {
          return Response.json({
            requestId: "request",
            results: [{ id: "exa-result", title: "Exa result", url: "https://example.com/same" }],
          });
        }
        if (url.startsWith("https://api.search.brave.com/res/v1/web/search")) {
          return Response.json({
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
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    resetDefaultClientForTests();
    const search = requiredTool(captureOmpExtension().tools, "web_search");

    const single = await search.execute(
      "search-call",
      { query: "test query", provider: "all" },
      undefined,
      undefined,
      {} as never,
    );
    const searchMany = requiredTool(captureOmpExtension().tools, "web_search_many");
    const batch = await searchMany.execute(
      "search-call",
      { queries: ["test query"], provider: "all" },
      undefined,
      undefined,
      {} as never,
    );

    const brave = { provider: "brave", title: "Brave result", snippet: "duplicate" };
    const text = (result: Readonly<{ content: readonly unknown[] }>): string =>
      (result.content[0] as { text: string }).text;
    expect(single.details).toMatchObject({
      result: { results: [{ provider: "exa", providers: ["exa", "brave"], evidence: [brave] }] },
    });
    expect(batch.details).toMatchObject({
      result: [{ results: [{ provider: "exa", evidence: [brave] }] }],
    });
    if (!searchMany.renderResult) throw new Error("Missing OMP result renderer");
    const rendered = searchMany.renderResult(batch, { expanded: false, isPartial: false }, theme);
    expect(renderedText(rendered)).toBe("✓ 1 query");
    for (const result of [single, batch]) {
      expect(text(result)).toMatch(/Providers: exa, brave[\s\S]*Evidence:\n1\. Brave result/u);
    }
    for (const result of [single, batch]) {
      expect(text(result).match(/Exa result/gu)).toHaveLength(1);
    }
  });

  it("keeps links and images out of a read unless asked", async () => {
    const providerName = `omplinked${Math.random().toString(36).slice(2)}`;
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
    const read = requiredTool(captureOmpExtension().tools, "web_read");

    const bounded = await read.execute(
      "read-call",
      { url: "https://example.com", provider: providerName },
      undefined,
      undefined,
      {} as never,
    );
    const requested = await read.execute(
      "read-call",
      { url: "https://example.com", provider: providerName, links: true, images: true },
      undefined,
      undefined,
      {} as never,
    );

    expect(bounded.details).toMatchObject({ result: { result: { content: "Linked page" } } });
    expect(bounded.details).not.toHaveProperty("result.result.links");
    expect(bounded.details).not.toHaveProperty("result.result.images");
    expect(requested.details).toMatchObject({
      result: { result: { links: page.links, images: page.images } },
    });
  });

  it("executes provider discovery through the live package", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("unreachable")));
    const providers = requiredTool(captureOmpExtension().tools, "web_providers");

    const result = await providers.execute("call-1", {}, undefined, undefined, {} as never);
    const details = (
      result.details as {
        result: {
          runtime: { buildId: string };
          packageCapabilities: Readonly<Record<string, unknown>>;
          providers: ProviderStatus[];
        };
      }
    ).result;

    expect(details.runtime.buildId).toMatch(/^[a-f0-9]{12}$/u);
    expect(details.packageCapabilities).toMatchObject({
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
    const jina = details.providers.find((provider) => provider.name === "jina");
    expect(jina?.capabilities.search.supported).toBe(true);
    expect(jina?.capabilities.searchImage).toEqual({ supported: false });
    expect(jina?.capabilities.read.supported).toBe(true);
    expect(result.content[0]?.type).toBe("text");
    if (!providers.renderResult) throw new Error("Missing providers renderer");
    const rendered = renderedText(
      providers.renderResult(result, { expanded: true, isPartial: false }, theme),
    );
    expect(rendered).toMatch(/[✓⚠·] jina /u);
    expect(rendered).not.toContain('{"runtime"');
  });
  it("takes blank optional strings as unset", async () => {
    const providerName = `blank-omp-${Math.random().toString(36).slice(2)}`;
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
    const { tools } = captureOmpExtension();

    const searchOptions = { provider: providerName, category: "", startPublishedDate: "" };
    const readOptions = { provider: providerName, format: "", targetSelector: "" };
    const urls = ["https://example.com/a", "https://example.com/b"];
    const run = (name: string, args: Readonly<Record<string, unknown>>) =>
      requiredTool(tools, name).execute("blank-call", args, undefined, undefined, {} as never);
    const search = await run("web_search", { ...searchOptions, query: "first", continuation: "" });
    const read = await run("web_read", { ...readOptions, url: urls[0], continuation: "" });
    const searches = await run("web_search_many", {
      ...searchOptions,
      queries: ["first", "second"],
    });
    const reads = await run("web_read_many", { ...readOptions, urls });

    expect(search.details).toMatchObject({ result: { provider: providerName } });
    expect(read.details).toMatchObject({ result: { provider: providerName } });
    expect(searches.details).toMatchObject({ result: [{ query: "first" }, { query: "second" }] });
    expect(reads.details).toMatchObject({ result: urls.map((url) => ({ url })) });
  });
});
