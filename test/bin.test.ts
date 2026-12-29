import { execFile } from "node:child_process";
import {
  cpSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vite-plus/test";
import { packSource } from "./fixtures/pack.ts";

const execute = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const hook = fileURLToPath(new URL("fixtures/record-loads.mjs", import.meta.url));
/** The dist/ packed from the current source, never the checkout's own. */
let packed = "";

/**
 * Environment for a served bin, without an inherited WEB_DIST.
 * @param extra - What this build needs on top.
 * @returns {Record<string, string>} The variables that are set.
 */
function served(extra: Readonly<Record<string, string>>): Record<string, string> {
  const { WEB_DIST: _inherited, ...inherited } = process.env;
  return Object.fromEntries(
    Object.entries({ ...inherited, ...extra }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

/**
 * Runs `mcp` from a built bin under the load hook with stdin closed, so the server ends as soon as
 * it has started. An inherited WEB_DIST is dropped, so only `environment` sets it.
 * @param bin - Path to a `dist/cli.mjs`.
 * @param environment - Extra environment for the run.
 * @returns {Promise<{ loaded: string[]; stderr: string }>} Every module URL the run loaded, and
 * what it wrote to stderr.
 */
async function mcpRun(
  bin: string,
  environment: Readonly<Record<string, string>> = {},
): Promise<{ loaded: string[]; stderr: string }> {
  const pending = execute(process.execPath, ["--import", hook, bin, "mcp"], {
    cwd: root,
    env: served(environment),
    timeout: 10_000,
  });
  pending.child.stdin?.end();
  const { stderr } = await pending;
  const report = /@loaded (\[.*\])/u.exec(stderr)?.[1];
  if (report === undefined) throw new Error(`the load hook reported nothing: ${stderr}`);
  return { loaded: JSON.parse(report) as string[], stderr };
}

/**
 * Runs `mcp` like `mcpRun` and keeps only the loads.
 * @param bin - Path to a `dist/cli.mjs`.
 * @param environment - Extra environment for the run.
 * @returns {Promise<string[]>} Every module URL the run loaded.
 */
async function mcpLoads(
  bin: string,
  environment: Readonly<Record<string, string>> = {},
): Promise<string[]> {
  return (await mcpRun(bin, environment)).loaded;
}

/**
 * Copies the named checkout entries and the freshly packed dist/ into a new directory.
 * @param parent - Directory to create the copy in.
 * @param entries - Paths relative to the repo root, besides `dist`.
 * @returns {string} The copy, removed when the test finishes.
 */
function copyOf(parent: string, entries: readonly string[]): string {
  mkdirSync(parent, { recursive: true });
  const copy = mkdtempSync(join(parent, "web-bin-"));
  onTestFinished(() => rmSync(copy, { recursive: true, force: true }));
  cpSync(packed, join(copy, "dist"), { recursive: true });
  for (const entry of entries) cpSync(join(root, entry), join(copy, entry), { recursive: true });
  return copy;
}

/**
 * A checkout outside node_modules: packed dist/ next to every file `createSourceBuildId` hashes.
 * @returns {string} The checkout, removed when the test finishes.
 */
function checkout(): string {
  const copy = copyOf(tmpdir(), [
    "src",
    "extensions/pi",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "build.config.ts",
    ...globSync("tsconfig*.json", { cwd: root }),
  ]);
  symlinkSync(join(root, "node_modules"), join(copy, "node_modules"));
  return copy;
}

/** Where `mcp` runs from: live `src/`, or the bundle under `WEB_DIST=1`. */
const builds = [
  { from: "src/", env: {} },
  { from: "the bundle", env: { WEB_DIST: "1" } },
] as const;

const toolNames = [
  "web_search",
  "web_image_search",
  "web_read",
  "web_reveal",
  "web_providers",
  "web_search_many",
  "web_read_many",
];

/**
 * Connects an SDK client to `mcp`, closed when the test finishes.
 * @param env - Picks the build.
 * @param mode - Protocol era the client insists on.
 * @returns {Promise<Client>} The connected client.
 */
async function connect(
  env: Readonly<Record<string, string>>,
  mode: "legacy" | Readonly<{ pin: string }>,
): Promise<Client> {
  const bin = join(checkout(), "dist/cli.mjs");
  const client = new Client(
    { name: "web-test", version: "1.0.0" },
    { versionNegotiation: { mode } },
  );
  onTestFinished(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [bin, "mcp"],
      env: served(env),
      stderr: "ignore",
    }),
  );
  return client;
}

/**
 * Plays Antigravity's opening: a 2026 discover, a notification with no envelope, a 2026 `tools/list`.
 * @param env - Picks the build.
 * @returns {Promise<unknown>} The `result` of the `tools/list`.
 */
async function antigravityTools(env: Readonly<Record<string, string>>): Promise<unknown> {
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "web-test", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const pending = execute(process.execPath, [join(checkout(), "dist/cli.mjs"), "mcp"], {
    env: served(env),
    timeout: 10_000,
  });
  pending.child.stdin?.end(
    [
      { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta } },
      { jsonrpc: "2.0", method: "notifications/roots/list_changed", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta } },
    ]
      .map((message) => `${JSON.stringify(message)}\n`)
      .join(""),
  );
  const { stdout } = await pending;
  const answers = stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { id?: number; result?: unknown });
  return answers.find((answer) => answer.id === 2)?.result;
}

describe("built bin", () => {
  beforeAll(() => {
    packed = mkdtempSync(join(tmpdir(), "web-bin-dist-"));
    packSource(packed);
  });

  afterAll(() => {
    if (packed) rmSync(packed, { recursive: true, force: true });
  });

  it("serves mcp from src/ inside the checkout", async () => {
    const copy = checkout();
    const source = pathToFileURL(join(copy, "src/")).href;
    const loaded = await mcpLoads(join(copy, "dist/cli.mjs"));
    expect(loaded).toContain(`${source}commands/mcp.ts`);
    expect(loaded).toContain(`${source}mcp.ts`);
    expect(loaded).not.toContain(pathToFileURL(join(copy, "dist/mcp.mjs")).href);
  });

  it("falls back to the bundle when src/ no longer exports serveMcp", async () => {
    const copy = checkout();
    writeFileSync(join(copy, "src/commands/mcp.ts"), "export async function serve() {}\n");
    const { loaded, stderr } = await mcpRun(join(copy, "dist/cli.mjs"));
    expect(loaded).toContain(pathToFileURL(join(copy, "dist/mcp.mjs")).href);
    expect(stderr).toContain(`${join(copy, "src/commands/mcp.ts")} has no serveMcp`);
    expect(stderr).toContain("vp run build");
  });

  it.each(builds)("lets a client pinned to 2026 listen, from $from", async ({ env }) => {
    const client = await connect(env, { pin: "2026-07-28" });
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    const subscription = await client.listen({ toolsListChanged: true });
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(toolNames);
    await subscription.close();
  });

  it.each(builds)("still opens a 2025 client with initialize, from $from", async ({ env }) => {
    const client = await connect(env, "legacy");
    expect(client.getNegotiatedProtocolVersion()).toMatch(/^2025-/u);
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(toolNames);
  });

  it.each(builds)(
    "keeps Antigravity on 2026 after its bare notification, from $from",
    async ({ env }) => {
      expect(await antigravityTools(env)).toMatchObject({ resultType: "complete" });
    },
  );

  it("keeps the bundle under WEB_DIST=1", async () => {
    const copy = checkout();
    const loaded = await mcpLoads(join(copy, "dist/cli.mjs"), { WEB_DIST: "1" });
    expect(loaded.filter((url) => url.startsWith(pathToFileURL(join(copy, "src/")).href))).toEqual(
      [],
    );
    expect(loaded).toContain(pathToFileURL(join(copy, "dist/mcp.mjs")).href);
  });

  it("keeps the bundle in a copy under node_modules, where Node strips no types", async () => {
    const copy = copyOf(join(root, "node_modules/.cache"), ["src", "package.json"]);
    const loaded = await mcpLoads(join(copy, "dist/cli.mjs"));
    expect(loaded.filter((url) => url.startsWith(pathToFileURL(join(copy, "src/")).href))).toEqual(
      [],
    );
    expect(loaded).toContain(pathToFileURL(join(copy, "dist/mcp.mjs")).href);
  });

  it("keeps the bundle when src/commands is missing, as in the npm package", async () => {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      readonly files: readonly string[];
    };
    const copy = copyOf(tmpdir(), [
      ...manifest.files.filter((file) => file !== "dist"),
      "package.json",
    ]);
    symlinkSync(join(root, "node_modules"), join(copy, "node_modules"));
    const loaded = await mcpLoads(join(copy, "dist/cli.mjs"));
    expect(loaded).toContain(pathToFileURL(join(copy, "dist/mcp.mjs")).href);
  });
});
