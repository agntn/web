import { toAiTool } from "@agntn/tools/ai";

import { webTools } from "./tools.ts";

const [search, searchImage, read, reveal, providers, searchMany, readMany] = webTools();

/** `web_search` for the AI SDK: the model reads the text, your code reads `result`. */
export const searchTool = toAiTool(search);

/** `web_image_search` for the AI SDK, with the matches as `result`. */
export const searchImageTool = toAiTool(searchImage);

/** `web_search_many` keeps one outcome per query, including failures. */
export const searchManyTool = toAiTool(searchMany);

/** `web_read` for the AI SDK, with one page as `result`. */
export const readTool = toAiTool(read);

/** `web_read_many` keeps one outcome per URL, including failures. */
export const readManyTool = toAiTool(readMany);

/** `web_reveal` for the AI SDK, with the page's hidden parts as `result`. */
export const revealTool = toAiTool(reveal);

/** `web_providers` for the AI SDK, with the build and provider statuses as `result`. */
export const providersTool = toAiTool(providers);
