import { ToolInputError } from "@agntn/tools";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { type TSchema } from "typebox";
import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mockGetJSON = vi.fn();
const mockPostJSON = vi.fn();
const providerEnvKeys = [
  "EXA_API_KEY",
  "BRAVE_API_KEY",
  "CONTEXT_DEV_API_KEY",
  "FIRECRAWL_API_KEY",
  "JINA_API_KEY",
  "CERAMIC_API_KEY",
  "MARGINALIA_API_KEY",
  "MOJEEK_API_KEY",
  "OPENAI_CODEX_ACCESS_TOKEN",
  "OPENAI_CODEX_ACCOUNT_ID",
  "TAVILY_API_KEY",
  "TINYFISH_API_KEY",
  "SERPAPI_API_KEY",
  "SERPBASE_API_KEY",
] as const;

vi.mock("../src/core/client.ts", () => ({
  Client: vi.fn(function ClientMock() {
    return { getJSON: mockGetJSON };
  }),
  defaultClient: vi.fn(() => ({
    getJSON: mockGetJSON,
    postJSON: mockPostJSON,
  })),
}));

import { createMcpServer } from "../src/mcp.ts";
import { webTools } from "../src/tools.ts";
import { version } from "../src/version.ts";
import {
  EmptyImageUrlError,
  EmptyQueryError,
  EmptyUrlError,
  HTTPError,
  NoProviderAvailableError,
  RateLimitError,
} from "../src/core/errors.ts";
import { Provider } from "../src/core/provider.ts";
import { register } from "../src/core/registry.ts";
import type { ProviderConfig, SearchResult } from "../src/core/types.ts";

const [searchDefinition, imageSearchDefinition, readDefinition, , , manySearch, manyRead] =
  webTools();

type Args = Readonly<Record<string, unknown>>;
type Signal = Readonly<AbortSignal> | undefined;

/* Executors without the schema, as `definition.execute` runs; each answers `result`. */
const executeSearch = async (args: Args, signal?: Signal) =>
  dataOf((await searchDefinition.execute(args as never, signal ? { signal } : {})).details);
const executeSearchMany = async (args: Args) =>
  dataOf((await manySearch.execute(args as never, {})).details);
const executeImageSearch = async (args: Args, signal?: Signal) =>
  dataOf((await imageSearchDefinition.execute(args as never, signal ? { signal } : {})).details);
const executeRead = async (args: Args, signal?: Signal) =>
  dataOf((await readDefinition.execute(args as never, signal ? { signal } : {})).details);

/**
 * @param details - Details a web tool answered with.
 * @returns {unknown} What sits under `result`.
 */
function dataOf(details: Readonly<{ result: unknown }>): unknown {
  return details.result;
}

const openConnections: Array<{ close(): Promise<void> }> = [];
const customProviderCleanups: Array<() => void> = [];

async function connectTestClient(): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer();
  const client = new Client({ name: "web-test", version: "1.0.0" });
  openConnections.push(client, server);
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  await client.listTools();
  return client;
}

function untilAborted(
  _url: string,
  _headers?: Readonly<Record<string, string>>,
  signal?: Readonly<AbortSignal>,
): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

beforeEach(() => {
  for (const key of providerEnvKeys) vi.stubEnv(key, "");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const unregister of customProviderCleanups.splice(0).reverse()) unregister();
  await Promise.all(openConnections.splice(0).map((connection) => connection.close()));
});

describe("web MCP server", () => {
  it("forwards request cancellation through the MCP server handler", async () => {
    const providerName = `mcp-signal-${Math.random().toString(36).slice(2)}`;
    let providerSignal: AbortSignal | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    class SignalProvider extends Provider {
      static readonly providerName = providerName;
      static readonly defaultBaseURL = "https://signal.example.com";

      constructor(config: Readonly<ProviderConfig>) {
        super(config, SignalProvider);
      }

      async search(
        _query: string,
        options?: Readonly<{ signal?: Readonly<AbortSignal> }>,
      ): Promise<SearchResult[]> {
        providerSignal = options?.signal;
        markStarted?.();
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
            once: true,
          });
        });
      }
    }
    customProviderCleanups.push(register(SignalProvider));
    const client = await connectTestClient();
    const controller = new AbortController();

    const pending = client.callTool(
      { name: "web_search", arguments: { query: "test", provider: providerName } },
      { signal: controller.signal },
    );
    await started;
    controller.abort();

    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(providerSignal?.aborted).toBe(true));
  });

  it("advertises the capability tools as read-only", async () => {
    const client = await connectTestClient();

    const response = await client.listTools();

    expect(response.tools.map((tool) => tool.name)).toEqual([
      "web_search",
      "web_image_search",
      "web_read",
      "web_reveal",
      "web_providers",
      "web_search_many",
      "web_read_many",
    ]);
    expect(response.tools.map((tool) => tool.title)).toEqual([
      "⌕ Web Search",
      "▧ Search by Image",
      "↗ Web Read",
      "◐ Web Reveal",
      "◫ Web Providers",
      "⌕ Search Queries",
      "↗ Read Pages",
    ]);
    for (const tool of response.tools) {
      expect(tool.annotations).toMatchObject({
        title: tool.title,
        readOnlyHint: true,
        destructiveHint: false,
      });
    }
    const providers = response.tools.find((tool) => tool.name === "web_providers");
    expect(providers?.annotations).toMatchObject({ openWorldHint: false });
    const reveal = response.tools.find((tool) => tool.name === "web_reveal");
    expect(reveal?.annotations).toMatchObject({ openWorldHint: true });
    expect(reveal?.inputSchema).toMatchObject({ required: ["url"], additionalProperties: false });
    const searchInput = response.tools[0]?.inputSchema as {
      readonly properties: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    };
    expect(searchInput.properties.continuation).toMatchObject({
      type: "string",
      maxLength: 4096,
    });
    expect(searchInput.properties.favicon).toMatchObject({ type: "boolean" });
    const readInput = response.tools[2]?.inputSchema as {
      readonly properties: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    };
    expect(readInput.properties.maxChars).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 200_000,
    });
    expect(readInput.properties.continuation).toMatchObject({ type: "string", maxLength: 1024 });
    expect(readInput.properties.links).toMatchObject({ type: "boolean" });
    expect(readInput.properties.images).toMatchObject({ type: "boolean" });
  });

  it("distinguishes one input from a bounded list in discovery", async () => {
    const { tools } = await (await connectTestClient()).listTools();
    for (const [name, key, plural, item] of [
      ["web_search", "query", "queries", "news"],
      ["web_read", "url", "urls", "https://example.com"],
    ] as const) {
      const single = tools.find((tool) => tool.name === name)!;
      const many = tools.find((tool) => tool.name === `${name}_many`)!;
      expect(Value.Check(single.inputSchema as TSchema, { [key]: [item] })).toBe(false);
      expect(
        Value.Check(single.outputSchema as TSchema, {
          result: [{ [key]: item, error: "timeout" }],
        }),
      ).toBe(false);
      const accepts = (values: unknown) =>
        Value.Check(many.inputSchema as TSchema, { [plural]: values });
      expect(accepts([item])).toBe(true);
      expect(accepts(Array.from({ length: 10 }, () => item))).toBe(true);
      expect(accepts(Array.from({ length: 11 }, () => item))).toBe(false);
      expect(accepts([])).toBe(false);
      expect(accepts([item, " "])).toBe(false);
      expect(accepts(item)).toBe(false);
    }
  });

  it("advertises a time budget on web_search and web_read", async () => {
    const client = await connectTestClient();

    const response = await client.listTools();

    for (const name of ["web_search", "web_read", "web_search_many", "web_read_many"]) {
      const tool = response.tools.find((candidate) => candidate.name === name);
      const input = tool?.inputSchema as {
        readonly properties: Readonly<Record<string, unknown>>;
      };
      expect(input.properties.timeoutSeconds).toMatchObject({
        type: "integer",
        minimum: 1,
        maximum: 3_600,
      });
    }
  });

  it("advertises output schemas that reject malformed tool results", async () => {
    const client = await connectTestClient();
    const { tools } = await client.listTools();
    const invalidResults: Readonly<Record<string, unknown>> = {
      web_search: {
        result: { provider: 42, results: [], ignoredFilters: [], undeclaredFilters: [] },
      },
      web_search_many: { result: [{ query: "news", error: 42 }] },
      web_read_many: { result: [{ url: "https://example.com", error: 42 }] },
      web_image_search: { result: [{ pageUrl: 42 }] },
      web_read: {
        result: {
          result: { url: "https://example.com", content: "page" },
          requestedProvider: "auto",
          provider: "jina",
          attempts: "jina",
        },
      },
      web_reveal: {
        result: {
          url: "https://example.com",
          source: "https://example.com",
          bytes: "11",
          counts: {},
          findings: [],
        },
      },
      web_providers: { result: { runtime: {}, providers: [{ configured: "yes" }] } },
    };

    for (const tool of tools) {
      expect(tool.outputSchema).toMatchObject({
        type: "object",
        required: ["result"],
        additionalProperties: false,
      });
      expect(Value.Check(tool.outputSchema as TSchema, invalidResults[tool.name]), tool.name).toBe(
        false,
      );
    }

    const searchManyTool = tools.find((tool) => tool.name === "web_search_many");
    expect(
      Value.Check(searchManyTool!.outputSchema as TSchema, {
        result: [
          {
            query: "fanout query",
            provider: "all",
            results: [{ url: "https://example.com", title: "Example", snippet: "Result" }],
            filterReports: [],
          },
        ],
      }),
    ).toBe(false);
    const searchTool = tools.find((tool) => tool.name === "web_search");
    if (!searchTool?.outputSchema) throw new TypeError("Missing web_search output schema");
    expect(
      Value.Check(searchTool.outputSchema as TSchema, {
        result: {
          provider: "jina",
          results: [
            {
              url: "https://example.com",
              title: "Example",
              snippet: "Result",
              undocumentedField: true,
            },
          ],
          ignoredFilters: [],
          undeclaredFilters: [],
        },
      }),
    ).toBe(false);
  });

  it("answers web_search with the model text and the results as structured data", async () => {
    vi.stubEnv("JINA_API_KEY", "test-key");
    mockGetJSON.mockReset();
    mockGetJSON.mockResolvedValue({
      code: 200,
      status: 20000,
      data: [
        { title: "Test Result", url: "https://example.com", description: "A test description" },
      ],
    });
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_search",
      arguments: {
        query: "test query",
        provider: "jina",
        maxResults: 5,
        startPublishedDate: "2024-01-01",
      },
    });

    expect(response.isError).toBeUndefined();
    const payload = (response.structuredContent as { result: unknown }).result as Readonly<
      Record<string, unknown>
    >;
    expect(payload).toEqual({
      provider: "jina",
      ignoredFilters: ["startPublishedDate"],
      undeclaredFilters: [],
      results: [
        { title: "Test Result", url: "https://example.com", snippet: "A test description" },
      ],
      pagination: { status: "unsupported" },
    });
    expect(response.structuredContent).toEqual({ result: payload });
    expect((response.content as Array<{ type: string; text: string }>)[0]?.text).toBe(
      [
        '[provider=jina] 1 result(s) for "test query" [ignored=startPublishedDate]',
        "",
        "1. Test Result",
        "   https://example.com",
        "   Snippet: A test description",
      ].join("\n"),
    );
  });

  it("keeps a Tavily hit without raw content inside the output schema", async () => {
    vi.stubEnv("TAVILY_API_KEY", "test-key");
    mockPostJSON.mockReset();
    mockPostJSON.mockResolvedValue({
      query: "test query",
      results: [
        {
          title: "Test Result",
          url: "https://example.com",
          content: "A test snippet",
          score: 0.5,
          raw_content: null,
        },
      ],
    });
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_search",
      arguments: { query: "test query", provider: "tavily", maxResults: 1 },
    });

    expect(response.isError).toBeUndefined();
    expect(response.structuredContent).toEqual({
      result: {
        provider: "tavily",
        ignoredFilters: [],
        undeclaredFilters: [],
        results: [
          {
            title: "Test Result",
            url: "https://example.com",
            snippet: "A test snippet",
            score: 0.5,
          },
        ],
        pagination: { status: "unsupported" },
      },
    });
  });

  it("continues one provider search with the returned opaque token", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-key");
    mockGetJSON.mockReset();
    mockGetJSON
      .mockResolvedValueOnce({
        query: { more_results_available: true },
        web: { results: [] },
      })
      .mockResolvedValueOnce({
        query: { more_results_available: false },
        web: { results: [] },
      });
    const client = await connectTestClient();

    const firstResponse = await client.callTool({
      name: "web_search",
      arguments: { query: "test query", provider: "brave", maxResults: 1 },
    });
    const structured = firstResponse.structuredContent as
      | {
          readonly result?: {
            readonly pagination: { readonly status: string; readonly continuation?: string };
          };
        }
      | undefined;
    const first = structured?.result;
    if (first?.pagination.continuation === undefined) throw new Error("missing continuation");
    const secondResponse = await client.callTool({
      name: "web_search",
      arguments: {
        query: "test query",
        provider: "brave",
        maxResults: 1,
        continuation: first.pagination.continuation,
      },
    });

    expect(firstResponse.isError).toBeUndefined();
    expect(first.pagination.status).toBe("next");
    expect(new URL(String(mockGetJSON.mock.calls[1][0])).searchParams.get("offset")).toBe("1");
    expect(secondResponse.structuredContent).toMatchObject({
      result: { pagination: { status: "end" } },
    });
  });

  it("accepts registered custom providers for each implemented capability", async () => {
    const providerName = `mcpprovider${Math.random().toString(36).slice(2)}`;
    class McpProvider extends Provider {
      static readonly providerName = providerName;
      static readonly defaultBaseURL = "https://mcp.example.com";

      constructor(config: Readonly<ProviderConfig>) {
        super(config, McpProvider);
      }

      async search(): Promise<SearchResult[]> {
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
    customProviderCleanups.push(register(McpProvider));
    const client = await connectTestClient();

    const searchResult = await client.callTool({
      name: "web_search",
      arguments: { query: "custom query", provider: providerName },
    });
    const imageResult = await client.callTool({
      name: "web_image_search",
      arguments: { url: "https://example.com/input.jpg", provider: providerName },
    });
    const readResult = await client.callTool({
      name: "web_read",
      arguments: { url: "https://example.com", provider: providerName },
    });

    expect(searchResult.isError).toBeUndefined();
    expect(searchResult.structuredContent).toMatchObject({
      result: { provider: providerName, results: [{ title: "Custom" }] },
    });
    expect(imageResult.isError).toBeUndefined();
    expect(imageResult.structuredContent).toMatchObject({
      result: [{ provider: providerName, title: "Custom image" }],
    });
    expect(readResult.isError).toBeUndefined();
    expect(readResult.structuredContent).toMatchObject({
      result: { provider: providerName, result: { content: "Custom page" } },
    });
  });

  it("returns detailed search metadata as structured data", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", "test-key");
    mockPostJSON.mockReset();
    mockPostJSON.mockResolvedValue({
      success: true,
      id: "mcp-request",
      warning: "Partial coverage",
      creditsUsed: 2,
      data: { web: [] },
    });
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_search",
      arguments: { query: "test query", provider: "firecrawl" },
    });

    expect(response.isError).toBeUndefined();
    const payload = (response.structuredContent as { result: unknown }).result as Readonly<
      Record<string, unknown>
    >;
    expect(payload).toMatchObject({
      provider: "firecrawl",
      metadata: { id: "mcp-request", warning: "Partial coverage", creditsUsed: 2 },
    });
  });

  it("warns the model when Exa returns an undated page before a cutoff", async () => {
    vi.stubEnv("EXA_API_KEY", "test-key");
    mockPostJSON.mockResolvedValueOnce({
      results: [{ title: "Announcement", url: "https://example.com/news" }],
    });
    const client = await connectTestClient();
    const response = await client.callTool({
      name: "web_search",
      arguments: { query: "news", provider: "exa", endPublishedDate: "2023-01-01T00:00:00Z" },
    });

    const warning = "outside the requested range";
    expect(response.content).toHaveProperty("0.text", expect.stringContaining(warning));
    expect(response.structuredContent).toHaveProperty(
      "result.results.0.metadata.warning",
      expect.stringContaining(warning),
    );
  });

  it("returns structured fanout search results", async () => {
    vi.stubEnv("EXA_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("SearXNG unavailable")));
    mockPostJSON.mockReset();
    mockPostJSON.mockResolvedValue({
      requestId: "fanout-request",
      results: [{ title: "Fanout Result", url: "https://example.com", text: "page" }],
    });
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_search",
      arguments: { query: "test query", provider: "all" },
    });

    expect(response.isError).toBeUndefined();
    expect(response.structuredContent).toMatchObject({
      result: {
        results: [
          expect.objectContaining({
            provider: "exa",
            providers: ["exa"],
            url: "https://example.com",
          }),
        ],
        successfulProviders: ["exa"],
        errors: [],
      },
    });
    expect(response.structuredContent).not.toHaveProperty("result.results.0.evidence");
  });

  it("sends each fanout provider record once", async () => {
    vi.stubEnv("EXA_API_KEY", "test-key");
    vi.stubEnv("BRAVE_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("SearXNG unavailable")));
    mockPostJSON.mockReset();
    mockPostJSON.mockResolvedValue({
      requestId: "fanout-request",
      results: [{ title: "Exa result", url: "https://example.com/same", text: "page" }],
    });
    mockGetJSON.mockReset();
    mockGetJSON.mockResolvedValue({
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
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_search",
      arguments: { query: "test query", provider: "all" },
    });

    expect(response.isError).toBeUndefined();
    expect(response.structuredContent).toMatchObject({
      result: {
        results: [
          {
            provider: "exa",
            title: "Exa result",
            providers: ["exa", "brave"],
            evidence: [{ provider: "brave", title: "Brave result", snippet: "duplicate" }],
          },
        ],
      },
    });
    expect(response.structuredContent).not.toHaveProperty("result.results.0.evidence.1");
    const text = (response.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
    expect(text.match(/Exa result/gu)).toHaveLength(1);
    expect(text).toContain("Providers: exa, brave");
    expect(text.match(/Brave result/gu)).toHaveLength(1);
  });

  it("returns provider provenance in structured fanout batches", async () => {
    vi.stubEnv("EXA_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("SearXNG unavailable")));
    mockPostJSON.mockReset();
    mockPostJSON.mockResolvedValue({
      requestId: "fanout-batch-request",
      results: [{ title: "Fanout Result", url: "https://example.com", text: "page" }],
    });
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_search_many",
      arguments: { queries: ["test query"], provider: "all" },
    });

    expect(response.isError).toBeUndefined();
    expect(response.structuredContent).toMatchObject({
      result: [
        {
          query: "test query",
          provider: "all",
          results: [
            expect.objectContaining({
              provider: "exa",
              providers: ["exa"],
              url: "https://example.com",
            }),
          ],
        },
      ],
    });
    expect(response.structuredContent).not.toHaveProperty("result.0.results.0.evidence");
  });

  it("returns reverse image matches as structured data", async () => {
    vi.stubEnv("SERPAPI_API_KEY", "test-key");
    mockGetJSON.mockReset();
    mockGetJSON.mockResolvedValue({
      search_metadata: { id: "lens-id", status: "Success" },
      visual_matches: [
        {
          position: 1,
          title: "Matching page",
          link: "https://example.com/page",
          image: "https://example.com/full.jpg",
        },
      ],
    });
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_image_search",
      arguments: { url: "https://example.com/input.jpg", maxResults: 5 },
    });

    expect(response.isError).toBeUndefined();
    const payload = (response.structuredContent as { result: unknown })
      .result as readonly unknown[];
    expect(payload).toEqual([
      expect.objectContaining({
        pageUrl: "https://example.com/page",
        imageUrl: "https://example.com/full.jpg",
        provider: "serpapi",
      }),
    ]);
    expect(response.structuredContent).toEqual({ result: payload });
  });

  it("keeps separate ordered results for batched searches", async () => {
    vi.stubEnv("JINA_API_KEY", "test-key");
    mockGetJSON.mockReset();
    mockGetJSON
      .mockResolvedValueOnce({
        code: 200,
        status: 20000,
        data: [{ title: "First", url: "https://example.com/one", description: "one" }],
      })
      .mockRejectedValueOnce(new Error("second query failed"));
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_search_many",
      arguments: { queries: ["first query", "second query"], provider: "jina" },
    });

    expect(response.isError).toBeUndefined();
    const payload = (response.structuredContent as { result: unknown })
      .result as readonly unknown[];
    expect(payload).toEqual([
      {
        query: "first query",
        provider: "jina",
        results: [{ title: "First", url: "https://example.com/one", snippet: "one" }],
        filterReports: [],
        pagination: { status: "unsupported" },
      },
      { query: "second query", error: "second query failed" },
    ]);
    expect(response.structuredContent).toEqual({ result: payload });
  });

  it("returns structured scalar read results", async () => {
    mockGetJSON.mockReset();
    mockGetJSON.mockResolvedValue({
      code: 200,
      status: 20000,
      data: { url: "https://example.com", content: "page" },
    });
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_read",
      arguments: { url: "https://example.com", provider: "auto" },
    });

    expect(response.isError).toBeUndefined();
    expect(response.structuredContent).toEqual({
      result: {
        result: { url: "https://example.com", content: "page", truncated: false },
        requestedProvider: "auto",
        provider: "jina",
        attempts: ["jina"],
        failures: [],
      },
    });
  });

  it("shows the age of a Context cache hit without copying private metadata into the text", async () => {
    vi.stubEnv("CONTEXT_DEV_API_KEY", "test-key");
    const url = "https://example.com/news";
    const cache = { status: "hit", age_ms: 204664 };
    mockGetJSON.mockReset().mockResolvedValueOnce({
      url,
      markdown: "Yesterday's news",
      metadata: { finalUrl: url },
      cache_metadata: cache,
      key_metadata: { credits_remaining: 99123 },
    });
    const client = await connectTestClient();
    const response = await client.callTool({
      name: "web_read",
      arguments: { url, provider: "context" },
    });

    const text = (response.content as Array<{ text: string }>)[0]?.text ?? "";
    expect(text).toContain("Cache hit (204.664s old)\n\nYesterday's news");
    expect(text).not.toContain("99123");
    expect(response.structuredContent).toMatchObject({
      result: { result: { metadata: { cacheMetadata: cache } } },
    });
  });

  it("dates only the cached Firecrawl page in a batch", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", "test-key");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-23T10:57:00.015Z"));
    const cachedAt = "2026-09-23T10:56:56.515Z";
    mockPostJSON
      .mockReset()
      .mockResolvedValueOnce({ success: true, data: { markdown: "Copy", metadata: { cachedAt } } })
      .mockResolvedValueOnce({
        success: true,
        data: { markdown: "Fresh", metadata: { cacheState: "miss" } },
      });
    const client = await connectTestClient();
    const response = await client.callTool({
      name: "web_read_many",
      arguments: {
        provider: "firecrawl",
        urls: ["https://example.com/a", "https://example.com/b"],
      },
    });

    const text = (response.content as Array<{ text: string }>)[0]?.text ?? "";
    expect(text).toContain("Cache hit (3.5s old)\n\nCopy");
    expect(text).toContain("   https://example.com/b\n\nFresh");
  });

  it("keeps terminal escapes from a page out of the text and in the data", async () => {
    const hostile = "Za\u001B[31mżółć\r\n\tline\u202E two\u2028three 👩\u200D💻 می\u200Cروم";
    mockGetJSON.mockReset();
    mockGetJSON.mockResolvedValue({
      code: 200,
      status: 20000,
      data: { url: "https://example.com", content: hostile },
    });
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_read",
      arguments: { url: "https://example.com", provider: "jina" },
    });

    const text = (response.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
    expect(text).toContain("Zażółć\n\tline two three 👩\u200D💻 می\u200Cروم");
    for (const unsafe of ["\u001B", "\u202E", "\u2028"]) expect(text).not.toContain(unsafe);
    expect(response.structuredContent).toMatchObject({ result: { result: { content: hostile } } });
  });

  it("reports a Jina-only maxTokens left out of the fallback read", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", "test-key");
    mockGetJSON.mockReset();
    mockGetJSON.mockRejectedValue(new HTTPError(402, "https://r.jina.ai/", "Payment required"));
    mockPostJSON.mockResolvedValue({ success: true, data: { markdown: "page" } });
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_read",
      arguments: { url: "https://example.com", maxTokens: 500 },
    });

    expect(response.isError).toBeUndefined();
    expect(response.structuredContent).toMatchObject({
      result: {
        result: { content: "page" },
        provider: "firecrawl",
        attempts: ["jina", "firecrawl"],
        ignoredOptions: ["maxTokens"],
      },
    });
  });

  it("reports a spent Jina skipped on the next automatic read", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", "test-key");
    mockGetJSON.mockReset();
    mockGetJSON.mockRejectedValue(new HTTPError(402, "https://r.jina.ai/", "Payment required"));
    mockPostJSON.mockResolvedValue({ success: true, data: { markdown: "page" } });
    const client = await connectTestClient();
    const read = () =>
      client.callTool({ name: "web_read", arguments: { url: "https://example.com" } });

    await read();
    const response = await read();

    expect(response.isError).toBeUndefined();
    expect(response.structuredContent).toMatchObject({
      result: { provider: "firecrawl", attempts: ["firecrawl"], failures: [], skipped: ["jina"] },
    });
    expect(mockGetJSON).toHaveBeenCalledTimes(1);
  });

  it("keeps favicons out of a search unless asked", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-brave");
    mockGetJSON.mockResolvedValue({
      web: {
        results: [
          {
            title: "Brave Result",
            url: "https://brave.example.com",
            description: "Snippet",
            extra_snippets: [],
            meta_url: { favicon: "https://brave.example.com/favicon.ico" },
          },
        ],
      },
    });
    const client = await connectTestClient();

    const lean = await client.callTool({ name: "web_search", arguments: { query: "test" } });
    const requested = await client.callTool({
      name: "web_search",
      arguments: { query: "test", favicon: true },
    });

    expect(lean.isError).toBeUndefined();
    expect(lean.structuredContent).toMatchObject({
      result: { provider: "brave", results: [{ url: "https://brave.example.com" }] },
    });
    expect(lean.structuredContent).not.toHaveProperty("result.results.0.favicon");
    expect(requested.isError).toBeUndefined();
    expect(requested.structuredContent).toMatchObject({
      result: { results: [{ favicon: "https://brave.example.com/favicon.ico" }] },
    });
  });

  it("keeps links and images out of a read unless asked", async () => {
    mockGetJSON.mockReset();
    mockGetJSON.mockResolvedValue({
      code: 200,
      status: 20000,
      data: {
        url: "https://example.com",
        content: "page",
        links: ["https://example.com/a"],
        images: ["https://example.com/hero.png"],
      },
    });
    const client = await connectTestClient();

    const bounded = await client.callTool({
      name: "web_read",
      arguments: { url: "https://example.com" },
    });
    const requested = await client.callTool({
      name: "web_read",
      arguments: { url: "https://example.com", links: true, images: true },
    });

    expect(bounded.isError).toBeUndefined();
    expect(bounded.structuredContent).toMatchObject({
      result: { result: { content: "page", truncated: false } },
    });
    expect(bounded.structuredContent).not.toHaveProperty("result.result.links");
    expect(bounded.structuredContent).not.toHaveProperty("result.result.images");
    expect(requested.isError).toBeUndefined();
    expect(requested.structuredContent).toMatchObject({
      result: {
        result: { links: ["https://example.com/a"], images: ["https://example.com/hero.png"] },
      },
    });
  });

  it("keeps separate ordered results for batched reads", async () => {
    mockGetJSON.mockReset();
    mockGetJSON
      .mockResolvedValueOnce({
        code: 200,
        status: 20000,
        data: { url: "https://example.com/one", content: "one" },
      })
      .mockRejectedValueOnce(new Error("second read failed"));
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_read_many",
      arguments: {
        urls: ["https://example.com/one", "https://example.com/two"],
        provider: "auto",
      },
    });

    expect(response.isError).toBeUndefined();
    const payload = (response.structuredContent as { result: unknown })
      .result as readonly unknown[];
    expect(payload).toEqual([
      {
        url: "https://example.com/one",
        result: { url: "https://example.com/one", content: "one", truncated: false },
        requestedProvider: "auto",
        provider: "jina",
        attempts: ["jina"],
        failures: [],
      },
      { url: "https://example.com/two", error: "second read failed" },
    ]);
    expect(response.structuredContent).toEqual({ result: payload });
  });

  it("reports an unreachable local SearXNG instance", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));
    const client = await connectTestClient();

    const response = await client.callTool({ name: "web_providers", arguments: {} });

    expect(response.isError).toBeUndefined();
    const payload = (response.structuredContent as { result: unknown }).result as {
      readonly runtime: {
        readonly version: string;
        readonly buildId: string;
        readonly processStartedAt: string;
      };
      readonly packageCapabilities: Readonly<Record<string, unknown>>;
      readonly providers: readonly unknown[];
    };
    expect(payload.runtime).toMatchObject({
      version,
      processStartedAt: new Date(performance.timeOrigin).toISOString(),
    });
    expect(payload.runtime.buildId).toMatch(/^[a-f0-9]{12}$/);
    expect(payload.packageCapabilities).toMatchObject({
      execution: {
        deadline: {
          option: "deadline",
          unit: "unix-ms",
          agentOption: "timeoutSeconds",
          agentUnit: "seconds",
          agentMaximum: 3_600,
        },
      },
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
    expect(payload.providers).toContainEqual({
      name: "searxng",
      configured: true,
      envVar: null,
      reachable: false,
      searchFilters: ["category"],
      capabilities: {
        search: {
          supported: true,
          filters: ["category"],
          contentOptions: [],
          pagination: true,
          resultFields: ["score", "publishedDate", "image", "metadata"],
        },
        searchImage: { supported: false },
        read: { supported: false },
      },
    });
    expect(response.structuredContent).toEqual({ result: payload });
  });

  it("rejects a shared continuation even for one item", async () => {
    const client = await connectTestClient();
    for (const [name, args] of [
      ["web_search_many", { queries: ["first"] }],
      ["web_read_many", { urls: ["https://example.com"] }],
    ] as const) {
      const response = await client.callTool({
        name,
        arguments: { ...args, continuation: "opaque-token" },
      });
      expect(response.isError).toBe(true);
      expect((response.content as Array<{ text: string }>)[0]?.text).toContain("continuation");
    }
  });

  it("rejects arguments that miss the schema", async () => {
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_read",
      arguments: { url: "https://example.com", format: "pdf" },
    });

    expect(response.isError).toBe(true);
    expect(response.structuredContent).toBeUndefined();
    expect((response.content as Array<{ type: string; text: string }>)[0]).toMatchObject({
      type: "text",
    });
  });

  it("rejects prototype property names as unknown tools", async () => {
    const client = await connectTestClient();

    const response = await client.callTool({ name: "toString", arguments: {} });

    expect(response.isError).toBe(true);
    expect((response.content as Array<{ type: string; text: string }>)[0]?.text).not.toContain(
      "\n",
    );
  });

  it("escapes control bytes in an unknown tool name instead of echoing them", async () => {
    const client = await connectTestClient();

    const response = await client.callTool({ name: "bad\nname", arguments: {} });

    expect(response.isError).toBe(true);
    expect((response.content as Array<{ type: string; text: string }>)[0]?.text).not.toContain(
      "\n",
    );
  });
});

describe("web MCP executors", () => {
  beforeEach(() => {
    mockGetJSON.mockReset();
    mockPostJSON.mockReset();
    mockGetJSON.mockResolvedValue({ code: 200, status: 20000, data: [] });
  });

  it("does not select an unreachable local SearXNG instance by default", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));

    await expect(executeSearch({ query: "test" })).rejects.toBeInstanceOf(NoProviderAvailableError);
    expect(mockGetJSON).not.toHaveBeenCalled();
  });

  it("falls past 402 when the provider was selected automatically", async () => {
    vi.stubEnv("EXA_API_KEY", "test-exa");
    vi.stubEnv("BRAVE_API_KEY", "test-brave");
    mockPostJSON.mockRejectedValue(
      new HTTPError(402, "https://api.exa.ai/search", "Payment required"),
    );
    mockGetJSON.mockResolvedValue({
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
    });

    await expect(executeSearch({ query: "test" })).resolves.toMatchObject({
      provider: "brave",
      results: [expect.objectContaining({ url: "https://brave.example.com" })],
      attempts: ["exa", "brave"],
      failures: [
        {
          provider: "exa",
          error: "HTTP 402: https://api.exa.ai/search: Payment required",
        },
      ],
    });
  });

  it("names the provider whose key an automatic search rejected", async () => {
    vi.stubEnv("EXA_API_KEY", "revoked-exa");
    vi.stubEnv("BRAVE_API_KEY", "test-brave");
    mockPostJSON.mockRejectedValue(
      new HTTPError(401, "https://api.exa.ai/search", '{"error":"Invalid API key"}'),
    );
    const client = await connectTestClient();

    const response = await client.callTool({ name: "web_search", arguments: { query: "test" } });

    expect(response.isError).toBe(true);
    expect((response.content as Array<{ type: string; text: string }>)[0]?.text).toBe(
      'web_search failed: Authentication failed for exa: {"error":"Invalid API key"}',
    );
  });

  it("names the provider that rate limited an explicit search", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-brave");
    mockGetJSON.mockRejectedValue(new RateLimitError(30));
    const client = await connectTestClient();

    const response = await client.callTool({
      name: "web_search",
      arguments: { query: "test", provider: "brave" },
    });

    expect(response.isError).toBe(true);
    expect((response.content as Array<{ type: string; text: string }>)[0]?.text).toBe(
      "web_search failed: Rate limited by brave. Retry after 30s",
    );
  });

  it('serializes provider errors from an "all" search', async () => {
    vi.stubEnv("EXA_API_KEY", "test-exa");
    vi.stubEnv("BRAVE_API_KEY", "test-brave");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("SearXNG unavailable")));
    mockPostJSON.mockRejectedValue(new Error("Exa unavailable"));
    mockGetJSON.mockResolvedValue({
      web: {
        results: [
          {
            title: "Brave Result",
            url: "https://brave.example.com",
            description: "Partial result",
            extra_snippets: [],
            meta_url: { favicon: "" },
          },
        ],
      },
    });

    await expect(executeSearch({ query: "test", provider: "all" })).resolves.toMatchObject({
      results: [expect.objectContaining({ provider: "brave" })],
      errors: [{ provider: "exa", error: "Exa unavailable" }],
    });
  });

  it("passes content preferences through and validates booleans at the boundary", async () => {
    vi.stubEnv("EXA_API_KEY", "test-exa");
    mockPostJSON.mockResolvedValue({ requestId: "request", results: [] });

    await executeSearch({
      query: "test",
      provider: "exa",
      highlights: false,
      summary: true,
      fullText: true,
    });

    expect(mockPostJSON.mock.calls[0]?.[1]).toMatchObject({
      contents: { text: true, highlights: false, summary: true },
    });
    await expect(
      executeSearch({ query: "test", provider: "exa", summary: "true" }),
    ).rejects.toBeInstanceOf(ToolInputError);
  });

  it("forwards MCP cancellation through every executor", async () => {
    vi.stubEnv("EXA_API_KEY", "test-exa");
    vi.stubEnv("SERPAPI_API_KEY", "test-serpapi");
    mockPostJSON.mockResolvedValue({ requestId: "request", results: [] });
    mockGetJSON.mockResolvedValueOnce({ visual_matches: [] }).mockResolvedValueOnce({
      code: 200,
      status: 20_000,
      data: { url: "https://example.com", content: "page" },
    });
    const signal = new AbortController().signal;

    await executeSearch({ query: "test", provider: "exa" }, signal);
    await executeImageSearch({ url: "https://example.com/image.jpg", provider: "serpapi" }, signal);
    await executeRead({ url: "https://example.com", provider: "jina" }, signal);

    expect(mockPostJSON.mock.calls[0]?.[3]).toBe(signal);
    expect(mockGetJSON.mock.calls[0]?.[2]).toBe(signal);
    expect(mockGetJSON.mock.calls[1]?.[2]).toBe(signal);
  });

  it("returns what finished when timeoutSeconds cuts a fanout", async () => {
    vi.useFakeTimers();
    vi.stubEnv("EXA_API_KEY", "test-exa");
    vi.stubEnv("BRAVE_API_KEY", "test-brave");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("SearXNG unavailable")));
    mockPostJSON.mockResolvedValue({
      requestId: "fast-request",
      results: [{ title: "Fast", url: "https://example.com/fast", text: "finished" }],
    });
    mockGetJSON.mockImplementation(untilAborted);

    const single = expect(
      executeSearch({ query: "one", provider: "all", timeoutSeconds: 1 }),
    ).resolves.toMatchObject({
      results: [expect.objectContaining({ url: "https://example.com/fast", provider: "exa" })],
      successfulProviders: ["exa"],
      errors: [{ provider: "brave", error: "The operation deadline was exceeded" }],
    });
    const batch = expect(
      executeSearchMany({ queries: ["one", "two"], provider: "all", timeoutSeconds: 1 }),
    ).resolves.toEqual([
      expect.objectContaining({
        query: "one",
        provider: "all",
        results: [expect.objectContaining({ url: "https://example.com/fast" })],
        errors: [{ provider: "brave", error: "The operation deadline was exceeded" }],
      }),
      expect.objectContaining({
        query: "two",
        provider: "all",
        results: [expect.objectContaining({ url: "https://example.com/fast" })],
        errors: [{ provider: "brave", error: "The operation deadline was exceeded" }],
      }),
    ]);

    await vi.advanceTimersByTimeAsync(1_000);
    await single;
    await batch;
  });

  it("gives up a read after timeoutSeconds", async () => {
    vi.useFakeTimers();
    mockGetJSON.mockImplementation(untilAborted);

    const pending = expect(
      executeRead({ url: "https://example.com", provider: "jina", timeoutSeconds: 1 }),
    ).rejects.toMatchObject({ name: "TimeoutError" });

    await vi.advanceTimersByTimeAsync(1_000);
    await pending;
  });

  it("refuses real and serialized batches on single tools before any request", async () => {
    for (const query of [["first", "second"], '["first","second"]', "[]"]) {
      await expect(executeSearch({ query, provider: "jina" })).rejects.toThrow("web_search_many");
    }
    for (const url of [["https://example.com"], '["https://example.com"]', " [] "]) {
      await expect(executeRead({ url, provider: "jina" })).rejects.toThrow("web_read_many");
    }
    expect(mockGetJSON).not.toHaveBeenCalled();
    expect(mockPostJSON).not.toHaveBeenCalled();
  });

  it("keeps literal brackets in a search query", async () => {
    vi.stubEnv("EXA_API_KEY", "test-exa");
    mockPostJSON.mockResolvedValue({ requestId: "request", results: [] });
    await executeSearch({ query: "[draft notes", provider: "exa" });
    expect(mockPostJSON.mock.calls[0]?.[1]).toMatchObject({ query: "[draft notes" });
  });

  it("guards batch inputs even when the host skips the schema", async () => {
    for (const [tool, key] of [
      [manySearch, "queries"],
      [manyRead, "urls"],
    ] as const) {
      for (const [values, reason] of [
        ["one", ToolInputError],
        [[], TypeError],
        [["one", 2], ToolInputError],
        [[" "], key === "queries" ? EmptyQueryError : EmptyUrlError],
        [Array.from({ length: 11 }, () => "one"), RangeError],
      ] as const) {
        await expect(tool.execute({ [key]: values } as never, {})).rejects.toBeInstanceOf(reason);
      }
      await expect(
        tool.execute({ [key]: ["one"], continuation: "token" } as never, {}),
      ).rejects.toThrow("continuation");
    }
    expect(mockPostJSON).not.toHaveBeenCalled();
    expect(mockGetJSON).not.toHaveBeenCalled();
  });

  it("rejects a time budget outside the schema when a host skips validation", async () => {
    await expect(
      executeSearch({ query: "test", provider: "exa", timeoutSeconds: 0 }),
    ).rejects.toBeInstanceOf(ToolInputError);
    await expect(
      executeRead({ url: "https://example.com", provider: "jina", timeoutSeconds: 3_601 }),
    ).rejects.toBeInstanceOf(RangeError);
    expect(mockPostJSON).not.toHaveBeenCalled();
    expect(mockGetJSON).not.toHaveBeenCalled();
  });

  it("guards the empty-query contract when a host skips validation", async () => {
    await expect(executeSearch({})).rejects.toBeInstanceOf(EmptyQueryError);
    await expect(executeSearch({ query: "   " })).rejects.toBeInstanceOf(EmptyQueryError);
  });

  it("guards reverse image search when schema validation is skipped", async () => {
    await expect(executeImageSearch({ url: "" })).rejects.toBeInstanceOf(EmptyImageUrlError);
    await expect(
      executeImageSearch({ url: "https://example.com/input.jpg", provider: "brave" }),
    ).rejects.toBeInstanceOf(ToolInputError);
    await expect(
      executeImageSearch({ url: "https://example.com/input.jpg", maxResults: 21 }),
    ).rejects.toBeInstanceOf(ToolInputError);
    expect(mockGetJSON).not.toHaveBeenCalled();
  });

  it("distinguishes automatic and explicit reader provenance", async () => {
    mockGetJSON.mockResolvedValue({
      code: 200,
      status: 20000,
      data: { url: "https://example.com", content: "page" },
    });

    await expect(executeRead({ url: "https://example.com" })).resolves.toEqual({
      result: { url: "https://example.com", content: "page", truncated: false },
      requestedProvider: "auto",
      provider: "jina",
      attempts: ["jina"],
      failures: [],
    });
    await expect(
      executeRead({ url: "https://example.com", provider: "auto" }),
    ).resolves.toMatchObject({ requestedProvider: "auto", provider: "jina" });
    await expect(
      executeRead({ url: "https://example.com", provider: "jina" }),
    ).resolves.toMatchObject({ requestedProvider: "jina", provider: "jina" });
  });

  it("guards the empty-url contract when a host skips validation", async () => {
    await expect(executeRead({ url: "" })).rejects.toBeInstanceOf(EmptyUrlError);
  });

  it("accepts maxResults at the declared hard cap", async () => {
    vi.stubEnv("JINA_API_KEY", "test-key");
    await executeSearch({ query: "test", provider: "jina", maxResults: 20 });

    const requestUrl = String(mockGetJSON.mock.calls[0]?.[0]);
    expect(requestUrl).toContain("count=20");
  });

  it("rejects a string includeDomains before it iterates per character", async () => {
    vi.stubEnv("JINA_API_KEY", "test-key");
    await expect(
      executeSearch({ query: "test", provider: "jina", includeDomains: "github.com" }),
    ).rejects.toBeInstanceOf(ToolInputError);

    await executeSearch({
      query: "test",
      provider: "jina",
      includeDomains: ["github.com"],
    });
    const requestUrl = String(mockGetJSON.mock.calls[0]?.[0]);
    expect(requestUrl).toContain("site=github.com");
  });

  it("passes Firecrawl source and category arrays through the executor", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", "test-key");
    mockPostJSON.mockResolvedValue({ success: true, data: { web: [] } });

    await executeSearch({
      query: "test",
      provider: "firecrawl",
      sources: ["web", "news"],
      categories: ["developer"],
    });

    expect(mockPostJSON.mock.calls[0]?.[1]).toMatchObject({
      sources: ["web", "news"],
      categories: ["developer"],
    });
    await expect(
      executeSearch({ query: "test", provider: "firecrawl", sources: "news" }),
    ).rejects.toBeInstanceOf(ToolInputError);
  });

  it("rejects fractional maxTokens and a non-boolean noCache at the boundary", async () => {
    await expect(
      executeRead({ url: "https://example.com", maxTokens: 10.5 }),
    ).rejects.toBeInstanceOf(ToolInputError);
    await expect(
      executeRead({ url: "https://example.com", maxChars: 200_001 }),
    ).rejects.toBeInstanceOf(ToolInputError);
    await expect(
      executeRead({ url: "https://example.com", noCache: "yes" }),
    ).rejects.toBeInstanceOf(ToolInputError);
  });

  it("rejects malformed maxResults instead of silently changing the request", async () => {
    for (const maxResults of ["5", Number.NaN, 10.9, 21]) {
      await expect(
        executeSearch({ query: "test", provider: "jina", maxResults }),
      ).rejects.toBeInstanceOf(ToolInputError);
    }
  });

  it("reads through automatic selection when the provider arrives blank", async () => {
    mockGetJSON.mockResolvedValue({
      code: 200,
      status: 20000,
      data: { url: "https://example.com", content: "page" },
    });

    await expect(
      executeRead({ url: "https://example.com", provider: "   " }),
    ).resolves.toMatchObject({ requestedProvider: "auto", provider: "jina" });
    await expect(
      executeRead({ url: "https://example.com", provider: "nope" }),
    ).rejects.toBeInstanceOf(ToolInputError);
  });

  it("takes schema-valid empty optional values as unset", async () => {
    vi.stubEnv("JINA_API_KEY", "test-key");
    await executeSearch({ query: "test", provider: "jina", category: "", includeDomains: [] });

    expect(mockGetJSON.mock.calls[0]?.[0]).toBeDefined();
  });
});
