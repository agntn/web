/** Terminal-safe rendering for the Pi and OMP extensions. It imports Node, never either host. */

import { stripVTControlCharacters } from "node:util";

import stringWidth from "string-width";

import type { ProviderCapabilities, ProviderResultLimit } from "./core/provider.ts";
import type { ProviderStatus } from "./core/resolve.ts";
import { webToolTitle, type WebToolName } from "./tool-titles.ts";

export { webToolTitle, type WebToolName };

/** Colors used by the shared web presentation. */
export type StatusColor =
  | "accent"
  | "dim"
  | "error"
  | "muted"
  | "success"
  | "toolOutput"
  | "toolTitle";

/** Theme methods shared by the Pi and OMP render adapters. */
export interface StatusTheme {
  readonly fg?: (color: StatusColor, text: string) => string;
  readonly bold?: (text: string) => string;
}

/** Render state fields exposed across Pi and OMP. */
export interface RenderOptions {
  readonly expanded?: boolean;
  readonly isPartial?: boolean;
  readonly spinnerFrame?: number;
  readonly executionStarted?: boolean;
  readonly viewportWidth?: number;
}

/** Width-aware component shared by the Pi and OMP adapters. */
export interface ViewportText {
  readonly render: (width: number) => string[];
  readonly invalidate: () => void;
}

/** Small common result shape consumed by both host renderers. */
export interface RenderedToolResult {
  readonly content?: readonly unknown[];
  readonly details?: unknown;
  readonly isError?: boolean;
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const FIELD_WIDTH = 88;
const META_WIDTH = 48;
const FIELD_SCAN_LIMIT = 2048;
const PREVIEW_LINES = 10;
const PREVIEW_WIDTH = 180;
const TERMINAL_UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const TERMINAL_CONTENT_UNSAFE =
  /[\p{Cc}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u206F]/gu;
const TERMINAL_CONTENT_SEPARATOR = /[\p{Zl}\p{Zp}]/u;
const TERMINAL_LAYOUT = new Set(["\t", "\n"]);
const MALFORMED_SURROGATE = /\p{Cs}/gu;
let graphemeSegmenter: Intl.Segmenter | undefined;

function getGraphemeSegmenter(): Intl.Segmenter {
  return (graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" }));
}

function cutAt(text: string, end: number): string {
  const last = text.codePointAt(end - 1);
  const splitsPair = last !== undefined && (last > 0xffff || (last >= 0xd800 && last <= 0xdbff));
  return text.slice(0, splitsPair ? end - 1 : end);
}

function clip(text: string, max: number): string {
  if (max <= 0) return "";
  if (stringWidth(text) <= max) return text;
  let clipped = "";
  let width = 0;
  for (const { segment } of getGraphemeSegmenter().segment(text)) {
    const segmentWidth = stringWidth(segment);
    if (width + segmentWidth > max - 1) break;
    clipped += segment;
    width += segmentWidth;
  }
  return `${clipped}…`;
}

function cleanTerminalText(text: string, preserveLayout = false): string {
  const cleaned = stripVTControlCharacters(text.replace(MALFORMED_SURROGATE, " ")).replace(
    preserveLayout ? TERMINAL_CONTENT_UNSAFE : TERMINAL_UNSAFE,
    (character) => (preserveLayout ? replaceContentControl(character) : " "),
  );
  return preserveLayout ? cleaned : cleaned.replaceAll(/\p{Zs}+/gu, " ");
}

function replaceContentControl(character: string): string {
  if (TERMINAL_LAYOUT.has(character)) return character;
  return TERMINAL_CONTENT_SEPARATOR.test(character) ? " " : "";
}

/** Sanitize one untrusted value before it reaches a terminal component.
 * @param value - Value crossing the terminal boundary.
 * @param max - Maximum rendered field width.
 * @returns {string} Terminal-safe single-line text.
 */
export function sanitizeTerminalText(value: unknown, max = FIELD_WIDTH): string {
  const text = String(value);
  const bounded = text.length > FIELD_SCAN_LIMIT ? `${cutAt(text, FIELD_SCAN_LIMIT - 1)}…` : text;
  return clip(cleanTerminalText(bounded).replaceAll(/\s+/g, " ").trim(), max);
}

/** Sanitize untrusted terminal content while preserving tabs and line breaks.
 * @param value - Value crossing the terminal boundary.
 * @returns {string} Text safe for terminal output with its layout intact.
 */
export function sanitizeTerminalContent(value: unknown): string {
  return cleanTerminalText(String(value).replaceAll(/\r\n?/g, "\n"), true);
}

/**
 * Format one provider's machine-readable capability matrix for terminal and model text.
 * @param status - Provider status fields carrying capability metadata.
 * @returns {string} Compact capability labels.
 */
export function formatProviderCapabilities(
  status: Readonly<Pick<ProviderStatus, "capabilities" | "searchFilters" | "searchCategories">>,
): string {
  const { capabilities } = status;
  return [
    `operations=${supportedOperations(capabilities) || "none"}`,
    `filters=${joinCapabilityValues(status.searchFilters) || "none"}`,
    optionalCapabilityList("categories", status.searchCategories),
    optionalCapabilityList("contentOptions", capabilities.search.contentOptions),
    capabilities.search.pagination === true ? "pagination=continuation" : undefined,
    formatResultLimit("searchLimit", capabilities.search.resultLimit),
    formatResultLimit("imageLimit", capabilities.searchImage.resultLimit),
    optionalCapabilityList("resultFields", capabilities.search.resultFields),
    optionalCapabilityList("readOptions", capabilities.read.options),
    optionalCapabilityList("formats", capabilities.read.formats),
  ]
    .filter((label): label is string => label !== undefined)
    .join(" ");
}

function supportedOperations(capabilities: Readonly<ProviderCapabilities>): string {
  return (["search", "searchImage", "read"] as const)
    .filter((operation) => capabilities[operation].supported)
    .join(",");
}

function joinCapabilityValues(values: readonly string[] | undefined): string {
  return values?.map((value) => sanitizeTerminalText(value)).join(",") ?? "";
}

function optionalCapabilityList(
  name: string,
  values: readonly string[] | undefined,
): string | undefined {
  const joined = joinCapabilityValues(values);
  return joined ? `${name}=${joined}` : undefined;
}

function formatResultLimit(
  name: string,
  limit: Readonly<ProviderResultLimit> | undefined,
): string | undefined {
  if (!limit) return undefined;
  if (limit.default === undefined) return `${name}=max:${limit.maximum}`;
  const maximum = limit.maximum === undefined ? "" : `..${limit.maximum}`;
  return `${name}=${limit.default}${maximum}`;
}

function paint(theme: Readonly<StatusTheme>, color: StatusColor, text: string): string {
  return theme.fg ? theme.fg(color, text) : text;
}

function viewportWidth(options: Readonly<RenderOptions> | undefined): number {
  const width = options?.viewportWidth;
  return width === undefined || !Number.isFinite(width)
    ? PREVIEW_WIDTH
    : Math.max(1, Math.floor(width));
}

/** Create a component that lays out its immutable content at the host viewport width.
 * @param renderText - Width-aware text factory.
 * @returns {ViewportText} Host-neutral component.
 */
export function createViewportText(renderText: (width: number) => string): ViewportText {
  let cachedWidth: number | undefined;
  let cachedLines: string[] | undefined;
  return {
    render(width: number) {
      const constrainedWidth = Math.max(1, Math.floor(width));
      if (cachedWidth !== constrainedWidth || cachedLines === undefined) {
        cachedWidth = constrainedWidth;
        cachedLines = renderText(constrainedWidth).split("\n");
      }
      return cachedLines;
    },
    invalidate() {
      cachedWidth = undefined;
      cachedLines = undefined;
    },
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function scalar(record: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = record[key];
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function listLength(record: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = record[key];
  return Array.isArray(value) ? value.length : undefined;
}

function callIcon(
  options: Readonly<RenderOptions> | undefined,
): Readonly<{ glyph: string; color: StatusColor }> {
  if (options?.isPartial === false) return { glyph: "✓", color: "success" };
  if (options?.spinnerFrame !== undefined) {
    return {
      glyph: SPINNER_FRAMES[options.spinnerFrame % SPINNER_FRAMES.length] ?? "⠋",
      color: "accent",
    };
  }
  return options?.executionStarted === true
    ? { glyph: "◌", color: "accent" }
    : { glyph: "·", color: "muted" };
}

/** Tools that take one URL, and what their call row says before the URL arrives. */
const URL_SUBJECTS: Readonly<Partial<Record<WebToolName, string>>> = {
  web_image_search: "Image",
  web_read: "Page",
  web_reveal: "Page",
};

/** Kinds a reveal's summary counts, the ones a reader never sees. */
const REVEAL_SUMMARY: readonly (readonly [string, string, string])[] = [
  ["comment", "comment", "comments"],
  ["hidden", "hidden element", "hidden elements"],
  ["field", "field", "fields"],
  ["camouflage", "camouflaged", "camouflaged"],
  ["invisible", "invisible run", "invisible runs"],
];

function operation(name: WebToolName): WebToolName {
  if (name === "web_search_many") return "web_search";
  if (name === "web_read_many") return "web_read";
  return name;
}

function batchCount(count: number | undefined, label: "queries" | "pages"): string {
  if (count === undefined) return "";
  if (count === 1) return label === "queries" ? "1 query" : "1 page";
  return `${count} ${label}`;
}

function inputSubject(name: WebToolName, record: Readonly<Record<string, unknown>>): string {
  if (name === "web_search_many") return batchCount(listLength(record, "queries"), "queries");
  if (name === "web_read_many") return batchCount(listLength(record, "urls"), "pages");
  if (name === "web_search") return sanitizeTerminalText(record.query ?? "Search");
  const urlSubject = URL_SUBJECTS[name];
  if (urlSubject !== undefined) return sanitizeTerminalText(record.url ?? urlSubject);
  return "Provider registry";
}

function searchInputMeta(record: Readonly<Record<string, unknown>>): string[] {
  const maxResults = scalar(record, "maxResults");
  const filterCount = [
    "includeDomains",
    "excludeDomains",
    "sources",
    "categories",
    "category",
    "startPublishedDate",
    "endPublishedDate",
  ].filter((key) => record[key] !== undefined).length;
  return [
    ...(maxResults ? [`top ${sanitizeTerminalText(maxResults, META_WIDTH)}`] : []),
    ...(filterCount > 0 ? [`${filterCount} filter${filterCount === 1 ? "" : "s"}`] : []),
  ];
}

function readInputMeta(record: Readonly<Record<string, unknown>>): string[] {
  const format = scalar(record, "format");
  const maxTokens = scalar(record, "maxTokens");
  return [
    ...(format ? [sanitizeTerminalText(format, META_WIDTH)] : []),
    ...(maxTokens ? [`${sanitizeTerminalText(maxTokens, META_WIDTH)} tokens`] : []),
  ];
}

function inputMeta(name: WebToolName, record: Readonly<Record<string, unknown>>): string[] {
  const provider = scalar(record, "provider");
  const operationMeta =
    name === "web_search"
      ? searchInputMeta(record)
      : name === "web_image_search"
        ? searchInputMeta(record).slice(0, 1)
        : name === "web_read"
          ? readInputMeta(record)
          : [];
  return [
    ...(provider ? [sanitizeTerminalText(provider, META_WIDTH)] : []),
    ...operationMeta,
  ].slice(0, 4);
}

/** Render one compact, terminal-safe tool call row.
 * @param name - Registered web tool name.
 * @param args - Untrusted model arguments.
 * @param options - Host render state.
 * @param theme - Active host theme.
 * @returns {string} One terminal row.
 */
export function renderWebToolCall(
  name: WebToolName,
  args: unknown,
  options: Readonly<RenderOptions> | undefined,
  theme: Readonly<StatusTheme>,
): string {
  const record = isRecord(args) ? args : {};
  const icon = callIcon(options);
  const title = webToolTitle(name);
  const width = viewportWidth(options);
  const prefixText = `${icon.glyph} ${title}`;
  const prefixWidth = stringWidth(prefixText);
  if (prefixWidth >= width) return paint(theme, icon.color, clip(prefixText, width));

  const subject = inputSubject(name, record);
  const meta = inputMeta(operation(name), record);
  const tail = clip([subject, meta.join(" · ")].filter(Boolean).join(" "), width - prefixWidth - 1);
  const prefix = [
    paint(theme, icon.color, icon.glyph),
    paint(theme, "toolTitle", theme.bold ? theme.bold(title) : title),
  ].join(" ");
  return tail ? `${prefix} ${paint(theme, "dim", tail)}` : prefix;
}

function resultText(result: Readonly<RenderedToolResult>): string {
  const content = result.content;
  if (content?.length === 1) {
    const first = content[0];
    return isRecord(first) && typeof first.text === "string" ? first.text.trimEnd() : "";
  }
  const parts: string[] = [];
  for (const part of content ?? []) {
    if (isRecord(part) && typeof part.text === "string") parts.push(part.text);
  }
  return parts.join("\n").trimEnd();
}

function detailText(record: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) return undefined;
  return value.length > FIELD_SCAN_LIMIT ? `${cutAt(value, FIELD_SCAN_LIMIT - 1)}…` : value;
}

function searchResultPreview(item: unknown): string[] {
  if (!isRecord(item)) return [];
  const title = detailText(item, "title");
  const url = detailText(item, "url") ?? detailText(item, "pageUrl");
  const snippet = detailText(item, "snippet");
  return [title, url, snippet].filter((value): value is string => value !== undefined);
}

function searchPreview(details: unknown): string | undefined {
  if (!isRecord(details)) return undefined;
  if (Array.isArray(details.results)) {
    return details.results.slice(0, 4).flatMap(searchResultPreview).join("\n") || undefined;
  }
  if (!Array.isArray(details.outcomes)) return undefined;
  const lines = details.outcomes.slice(0, 3).flatMap((outcome) => {
    if (!isRecord(outcome)) return [];
    const query = detailText(outcome, "query");
    const error = detailText(outcome, "error");
    const results = Array.isArray(outcome.results)
      ? outcome.results.slice(0, 2).flatMap(searchResultPreview)
      : [];
    return [query, error, ...results].filter((value): value is string => value !== undefined);
  });
  return lines.join("\n") || undefined;
}

function readPreview(details: unknown): string | undefined {
  if (!isRecord(details)) return undefined;
  const result = isRecord(details.result) ? details.result : undefined;
  if (result && typeof result.content === "string") return result.content;
  if (!Array.isArray(details.outcomes)) return undefined;
  const lines = details.outcomes.slice(0, PREVIEW_LINES).flatMap((outcome) => {
    if (!isRecord(outcome)) return [];
    const url = detailText(outcome, "url");
    const error = detailText(outcome, "error");
    const provider = detailText(outcome, "provider");
    return [url, error ?? provider].filter((value): value is string => value !== undefined);
  });
  return lines.join("\n") || undefined;
}

function providersPreview(details: unknown): string | undefined {
  if (!isRecord(details) || !Array.isArray(details.providers)) return undefined;
  const lines = details.providers.slice(0, PREVIEW_LINES + 1).flatMap((provider) => {
    if (!isRecord(provider)) return [];
    const name = detailText(provider, "name");
    if (!name) return [];
    const state =
      provider.configured !== true
        ? "not configured"
        : provider.reachable === false
          ? "unreachable"
          : "configured";
    return [`${name} · ${state}`];
  });
  return lines.join("\n") || undefined;
}

function revealPreview(details: unknown): string | undefined {
  if (!isRecord(details) || !Array.isArray(details.findings)) return undefined;
  const lines = details.findings.slice(0, PREVIEW_LINES).flatMap((finding) => {
    if (!isRecord(finding)) return [];
    const kind = detailText(finding, "kind") ?? "finding";
    const line = scalar(finding, "line") ?? "?";
    return [
      `${kind} line ${line}: ${detailText(finding, "value") ?? detailText(finding, "reason") ?? ""}`,
    ];
  });
  return lines.join("\n") || undefined;
}

function structuredPreview(name: WebToolName, details: unknown): string | undefined {
  if (name === "web_search" || name === "web_image_search") return searchPreview(details);
  if (name === "web_read") return readPreview(details);
  if (name === "web_reveal") return revealPreview(details);
  return providersPreview(details);
}

function previewText(name: WebToolName, details: unknown, text: string): string {
  const trimmed = text.trimStart();
  const serialized = trimmed.startsWith("{") || trimmed.startsWith("[");
  return serialized ? (structuredPreview(name, details) ?? text) : text;
}

/**
 * The data a web tool answered with, which every surface carries under `result` alone. Details a
 * session stored before that, with `result` beside other fields, pass through as they are.
 * @param details - Tool details as the host stored them.
 * @returns {unknown} What sits under `result`, or the details themselves.
 */
function toolData(details: unknown): unknown {
  const only = isRecord(details) ? Object.keys(details) : [];
  return isRecord(details) && only.length === 1 && only[0] === "result" ? details.result : details;
}

function successfulProvidersMeta(details: Readonly<Record<string, unknown>>): string | undefined {
  const count = listLength(details, "successfulProviders");
  if (count === undefined) return undefined;
  return `${count} provider${count === 1 ? "" : "s"}`;
}

function scalarSearchMeta(details: Readonly<Record<string, unknown>>): string[] {
  const count = scalar(details, "count") ?? listLength(details, "results")?.toString();
  const provider = scalar(details, "provider") ?? successfulProvidersMeta(details);
  const errors = listLength(details, "errors") ?? 0;
  const meta = count ? [`${sanitizeTerminalText(count, META_WIDTH)} results`] : [];
  if (provider) meta.push(sanitizeTerminalText(provider, META_WIDTH));
  if (errors > 0) meta.push(`${errors} provider error${errors === 1 ? "" : "s"}`);
  return meta;
}

function imageMeta(details: unknown): string[] {
  const results = Array.isArray(details)
    ? details.length
    : isRecord(details) && Array.isArray(details.results)
      ? details.results.length
      : undefined;
  const provider = isRecord(details) ? scalar(details, "provider") : undefined;
  return [
    ...(results === undefined ? [] : [`${results} matches`]),
    ...(provider ? [sanitizeTerminalText(provider, META_WIDTH)] : []),
  ];
}

function scalarReadMeta(details: Readonly<Record<string, unknown>>): string[] {
  const provider = scalar(details, "effectiveProvider") ?? scalar(details, "provider");
  const result = isRecord(details.result) ? details.result : undefined;
  const content = result && typeof result.content === "string" ? result.content : undefined;
  const attempts = listLength(details, "attempts") ?? 0;
  const meta = provider ? [sanitizeTerminalText(provider, META_WIDTH)] : [];
  if (content) meta.push(`${content.length.toLocaleString("en")} chars`);
  meta.push(...readTruncationMeta(result));
  if (attempts > 1) meta.push(`${attempts} attempts`);
  return meta;
}

function readTruncationMeta(result: Readonly<Record<string, unknown>> | undefined): string[] {
  return result?.truncated === true ? ["truncated"] : [];
}

/**
 * What a reveal found that no reader sees, counted, or how many findings it has otherwise.
 * @param details - The reveal result.
 * @returns {string[]} Counts such as `2 comments`, and `truncated` when the answer left some out.
 */
function revealMeta(details: unknown): string[] {
  if (!isRecord(details)) return [];
  const counts = isRecord(details.counts) ? details.counts : {};
  const hidden = REVEAL_SUMMARY.flatMap(([kind, one, many]) => {
    const count = counts[kind];
    return typeof count === "number" ? [`${count} ${count === 1 ? one : many}`] : [];
  });
  const findings = listLength(details, "findings") ?? 0;
  const meta = hidden.length > 0 ? hidden : [`${findings} finding${findings === 1 ? "" : "s"}`];
  return details.truncated === true ? [...meta.slice(0, 3), "truncated"] : meta;
}

function providersMeta(details: unknown): string[] {
  const record = isRecord(details) ? details : {};
  const providers = Array.isArray(record.providers) ? record.providers : [];
  const configured = providers.filter(
    (provider) => isRecord(provider) && provider.configured === true,
  ).length;
  const reachable = providers.filter(
    (provider) =>
      isRecord(provider) && provider.reachable !== false && provider.configured === true,
  ).length;
  return [
    `${configured}/${providers.length} configured`,
    ...(configured > 0 ? [`${reachable} reachable`] : []),
  ];
}

function resultMeta(name: WebToolName, details: unknown): string[] {
  if (name === "web_search") return isRecord(details) ? scalarSearchMeta(details) : [];
  if (name === "web_image_search") return imageMeta(details).slice(0, 4);
  if (name === "web_read") return isRecord(details) ? scalarReadMeta(details) : [];
  if (name === "web_reveal") return revealMeta(details).slice(0, 4);
  return providersMeta(details).slice(0, 4);
}

function firstLine(text: string): string {
  const newline = text.indexOf("\n");
  return newline === -1 ? text : text.slice(0, newline);
}

function previewBody(text: string, theme: Readonly<StatusTheme>, width: number): string[] {
  const lines: string[] = [];
  const indent = width > 2 ? "  " : "";
  const contentWidth = Math.max(1, Math.min(PREVIEW_WIDTH, width - stringWidth(indent)));
  let offset = 0;
  while (offset < text.length && lines.length < PREVIEW_LINES) {
    const windowEnd = Math.min(text.length, offset + FIELD_SCAN_LIMIT);
    const window = text.slice(offset, windowEnd);
    const newline = window.indexOf("\n");
    const rawLine = newline === -1 ? window : window.slice(0, newline);
    const line = clip(cleanTerminalText(rawLine).trimEnd(), contentWidth);
    lines.push(`${indent}${paint(theme, "toolOutput", line)}`);
    if (newline !== -1) {
      offset += newline + 1;
    } else if (windowEnd < text.length) {
      break;
    } else {
      offset = text.length;
    }
  }
  if (offset < text.length) {
    const marker = clip("… preview truncated", contentWidth);
    lines.push(`${indent}${paint(theme, "muted", marker)}`);
  }
  return lines;
}

function activityLabel(name: WebToolName): string {
  if (name === "web_search") return "Searching";
  if (name === "web_image_search") return "Matching image";
  if (name === "web_read") return "Reading";
  if (name === "web_reveal") return "Revealing";
  return "Checking providers";
}

function renderFailure(
  text: string,
  options: Readonly<RenderOptions>,
  theme: Readonly<StatusTheme>,
): string {
  const width = viewportWidth(options);
  if (width === 1) return paint(theme, "error", "✗");
  const description = sanitizeTerminalText(firstLine(text) || "Request failed", width - 2);
  return `${paint(theme, "error", "✗")} ${paint(theme, "dim", description)}`;
}

function resultVerb(name: WebToolName): string {
  if (name === "web_search") return "found";
  if (name === "web_image_search") return "matched";
  if (name === "web_read") return "read";
  if (name === "web_reveal") return "revealed";
  return "checked";
}

function renderPartial(
  name: WebToolName,
  options: Readonly<RenderOptions>,
  theme: Readonly<StatusTheme>,
): string {
  const icon = callIcon(options);
  const width = viewportWidth(options);
  if (width === 1) return paint(theme, icon.color, icon.glyph);
  const activity = clip(activityLabel(name), width - 2);
  return `${paint(theme, icon.color, icon.glyph)} ${paint(theme, "dim", activity)}`;
}

function renderBatchSummary(
  items: readonly unknown[],
  label: "queries" | "pages",
  options: Readonly<RenderOptions>,
  theme: Readonly<StatusTheme>,
): string {
  let failed = 0;
  for (const item of items) {
    if (isRecord(item) && typeof item.error === "string") failed++;
  }
  const count = batchCount(items.length, label);
  const width = viewportWidth(options);
  if (failed === 0) return paint(theme, "success", clip(`✓ ${count}`, width));
  if (failed === items.length) return renderFailure(`${count} failed`, options, theme);
  return paint(theme, "accent", clip(`! ${failed} of ${count} failed`, width));
}

function renderSummary(
  name: WebToolName,
  details: unknown,
  options: Readonly<RenderOptions>,
  theme: Readonly<StatusTheme>,
): string {
  if (name === "web_search" || name === "web_read") {
    const items = isRecord(details) && details.mode === "batch" ? details.outcomes : details;
    if (Array.isArray(items)) {
      return renderBatchSummary(items, name === "web_search" ? "queries" : "pages", options, theme);
    }
  }
  const meta = resultMeta(name, details);
  const verb = resultVerb(name);
  const prefixText = `✓ ${verb}`;
  const width = viewportWidth(options);
  const prefixWidth = stringWidth(prefixText);
  if (prefixWidth >= width) return paint(theme, "success", clip(prefixText, width));
  const tail = clip(meta.join(" · "), width - prefixWidth - 1);
  const prefix = `${paint(theme, "success", "✓")} ${paint(theme, "accent", verb)}`;
  return tail ? `${prefix} ${paint(theme, "muted", tail)}` : prefix;
}

/** Render a result summary and a bounded expanded preview.
 * @param name - Registered web tool name.
 * @param result - Tool content and structured details.
 * @param isError - Failure flag supplied by the host adapter.
 * @param options - Host render state.
 * @param theme - Active host theme.
 * @returns {string} Compact summary with an optional preview.
 */
export function renderWebToolResult(
  name: WebToolName,
  result: Readonly<RenderedToolResult>,
  isError: boolean,
  options: Readonly<RenderOptions>,
  theme: Readonly<StatusTheme>,
): string {
  if (isError || result.isError === true) {
    return renderFailure(resultText(result), options, theme);
  }
  const kind = operation(name);
  if (options.isPartial === true) return renderPartial(kind, options, theme);
  const text = resultText(result);
  const details = toolData(result.details);
  const header = renderSummary(kind, details, options, theme);
  const body =
    options.expanded === true && text
      ? previewBody(previewText(kind, details, text), theme, viewportWidth(options))
      : [];
  return body.length > 0 ? [header, ...body].join("\n") : header;
}
