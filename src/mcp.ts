import type { Server } from "@modelcontextprotocol/server";
import { createMcpServer as createToolServer } from "@agntn/tools/mcp";

import { serverInfo } from "./server-info.ts";
import { webTools } from "./tools.ts";

/**
 * MCP shares its tools with Pi, OMP and the AI SDK.
 * @returns {Server} Unconnected MCP server.
 */
export function createMcpServer(): Server {
  return createToolServer(serverInfo, webTools());
}
