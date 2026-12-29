import { AuthError, EmptyQueryError, WebError, normalizeError } from "../core/errors.ts";
import { Provider } from "../core/provider.ts";
import { CERAMIC_MAX_RESULTS } from "../core/providers.ts";
import type { ProviderConfig, SearchRequestOptions, SearchResult } from "../core/types.ts";

interface CeramicResult {
  readonly url: string;
  readonly title: string;
  readonly description: string;
}

export class CeramicProvider extends Provider {
  static readonly providerName = "ceramic";
  static readonly defaultBaseURL = "https://api.ceramic.ai";

  private readonly apiKey: string;

  constructor(config: Readonly<ProviderConfig>) {
    super(config, CeramicProvider);
    if (!config.apiKey) {
      throw new AuthError("Missing API key for Ceramic. Set CERAMIC_API_KEY", "ceramic");
    }
    this.apiKey = config.apiKey;
  }

  async search(query: string, options?: SearchRequestOptions): Promise<SearchResult[]> {
    const keywords = query.trim();
    if (!keywords) throw new EmptyQueryError();
    if (keywords.split(/\s+/u, 51).length > 50) {
      throw new WebError("Ceramic accepts at most 50 words. Shorten the search query.");
    }
    const maxResults = Math.min(Math.max(options?.maxResults ?? 10, 1), CERAMIC_MAX_RESULTS);
    try {
      const { result } = await this.client.postJSON<{ result: { results: CeramicResult[] } }>(
        `${this.baseURL}/search`,
        { query: keywords, maxResults },
        { Authorization: `Bearer ${this.apiKey}` },
        options?.signal,
      );
      return result.results.map(({ url, title, description }) => ({
        url,
        title,
        snippet: description,
      }));
    } catch (error) {
      throw normalizeError(error, "ceramic");
    }
  }
}
