import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { AuthError, EmptyQueryError, RateLimitError } from "../../src/core/errors.ts";
import { createSearchProvider } from "../../src/core/registry.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Ceramic", () => {
  it("keeps the whole description in snippet and sends only supported options", async () => {
    vi.stubEnv("CERAMIC_API_KEY", "test-ceramic");
    const description = "California rental laws. ".repeat(100);
    const url = "https://example.com/california-tenant-rights";
    const title = "California Tenant Rights Guide";
    const requests: Request[] = [];
    vi.stubGlobal(
      "fetch",
      async (
        input: string,
        init: {
          readonly body: string;
          readonly method: string;
          readonly headers: Readonly<Headers>;
        },
      ) => {
        requests.push(new Request(input, init));
        return Response.json({ result: { results: [{ url, title, description }] } });
      },
    );
    const provider = await createSearchProvider("ceramic");
    expect(
      await provider.search("California rental laws", { includeDomains: ["example.com"] }),
    ).toEqual([{ url, title, snippet: description }]);
    const [request] = requests;
    expect(request?.url).toBe("https://api.ceramic.ai/search");
    expect(request?.method).toBe("POST");
    expect(request?.headers.get("authorization")).toBe("Bearer test-ceramic");
    expect(await request?.json()).toEqual({ query: "California rental laws", maxResults: 10 });
  });

  it("accepts 50 words separated by extra whitespace and caps the result count at 20", async () => {
    const query = "word  \t".repeat(49) + "last";
    vi.stubGlobal("fetch", async (_url: string, init: { readonly body: string }) => {
      expect(JSON.parse(init.body)).toEqual({ query, maxResults: 20 });
      return Response.json({ result: { results: [] } });
    });
    const provider = await createSearchProvider("ceramic", { apiKey: "fixture" });
    expect(await provider.search(query, { maxResults: 21 })).toEqual([]);
  });

  it("refuses an empty query or a 51st word before sending anything", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const provider = await createSearchProvider("ceramic", { apiKey: "fixture" });
    await expect(provider.search("  ")).rejects.toThrow(EmptyQueryError);
    await expect(provider.search("word ".repeat(51))).rejects.toThrow("at most 50 words");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("names the missing key and preserves rate limits for fallback", async () => {
    vi.stubEnv("CERAMIC_API_KEY", "");
    await expect(createSearchProvider("ceramic")).rejects.toThrow(AuthError);
    vi.stubGlobal("fetch", async () => new Response(null, { status: 429 }));
    const provider = await createSearchProvider("ceramic", { apiKey: "fixture" });
    await expect(provider.search("leases")).rejects.toThrow(RateLimitError);
  });
});
