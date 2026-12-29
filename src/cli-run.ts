import { runCli } from "@agntn/tools/cli";

import { WebError } from "./core/errors.ts";
import { serverInfo } from "./server-info.ts";
import { webCommands, webTools } from "./tools.ts";
import { version } from "./version.ts";

/**
 * `search` and `read` already take lists on the command line.
 * @param argv - The words after `web`.
 * @returns {Promise<void>} Once the command has written its answer and set the exit code.
 */
export async function runWebCli(argv: readonly string[]): Promise<void> {
  await runCli(
    {
      name: "web",
      version,
      description: "Unified web search and read provider for agents and CLI",
      tools: webTools().filter((tool) => !tool.name.endsWith("_many")),
      commands: webCommands(),
      fallback: "search",
      mcp: serverInfo,
      expected: (error) => error instanceof WebError,
    },
    argv,
  );
}
