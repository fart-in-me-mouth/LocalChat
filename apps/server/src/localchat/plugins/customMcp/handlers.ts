import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpHttpServer from "../../../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { getPlugin, listPlugins } from "../../../persistence/LocalChatPlugins.ts";
import * as LocalChatConfirm from "../../LocalChatConfirm.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import * as LocalChatToolContext from "../../mcp/LocalChatToolContext.ts";
import {
  type CustomMcpProxyError,
  type DiscoveredMcpTool,
  MAX_CUSTOM_MCP_TOOL_JSON_BYTES,
  callCustomMcpTool,
  extractCachedDiscoveredTools,
} from "./proxy.ts";
import { CustomMcpToolkit } from "./tools.ts";

const jsonByteLength = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
const decodeJsonUnknown = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

function summarizeArgs(args: Readonly<Record<string, unknown>>): string {
  const keys = Object.keys(args);
  if (keys.length === 0) return "No arguments";
  const serialized = JSON.stringify(args);
  return serialized.length > 180 ? `${serialized.slice(0, 179)}…` : serialized;
}

const mapProxyError = (error: CustomMcpProxyError): OrchestratorMcpFailure =>
  new OrchestratorMcpFailure({
    code:
      error.code === "not_found" || error.code === "invalid_config" || error.code === "blocked_host"
        ? "invalid_request"
        : error.code === "disabled"
          ? "capability_denied"
          : "orchestration_error",
    message: error.message,
  });

const makeCustomMcpHandlers = () =>
  McpToolAccess.toLayer(CustomMcpToolkit, {
    lcx_custom_list: McpToolAccess.localChat(({ pluginId }) =>
      Effect.gen(function* () {
        yield* LocalChatToolContext.current;
        const sql = yield* SqlClient.SqlClient;
        const secrets = yield* LocalChatSecrets.LocalChatSecrets;

        const allPlugins = yield* listPlugins(sql, secrets).pipe(
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Could not list custom MCP plugins.",
              }),
          ),
        );

        const enabledCustom = allPlugins.filter(
          (p) => p.kind === "mcp" && p.enabled && (pluginId === undefined || p.id === pluginId),
        );
        const keptPlugins: Array<{
          readonly id: string;
          readonly name: string;
          readonly description: string;
          readonly status: string;
          readonly tools: ReadonlyArray<DiscoveredMcpTool>;
        }> = [];
        let truncated = false;

        for (const plugin of enabledCustom) {
          const allTools = extractCachedDiscoveredTools(plugin.config);
          const keptTools: DiscoveredMcpTool[] = [];

          for (const tool of allTools) {
            const candidatePlugin = {
              id: plugin.id,
              name: plugin.name,
              description: plugin.description,
              status: plugin.status,
              tools: [...keptTools, tool],
            };
            const candidatePayload = {
              plugins: [...keptPlugins, candidatePlugin],
              truncated: true,
            };
            if (jsonByteLength(candidatePayload) > MAX_CUSTOM_MCP_TOOL_JSON_BYTES) {
              // Retry with a compact inputSchema summary before dropping the tool.
              const compactTool: DiscoveredMcpTool = {
                name: tool.name,
                description: tool.description.slice(0, 140),
                inputSchema: { type: "object" },
              };
              const compactPayload = {
                plugins: [
                  ...keptPlugins,
                  { ...candidatePlugin, tools: [...keptTools, compactTool] },
                ],
                truncated: true,
              };
              if (jsonByteLength(compactPayload) > MAX_CUSTOM_MCP_TOOL_JSON_BYTES) {
                truncated = true;
                break;
              }
              keptTools.push(compactTool);
              truncated = true;
              continue;
            }
            keptTools.push(tool);
          }

          const nextEntry = {
            id: plugin.id,
            name: plugin.name,
            description: plugin.description,
            status: plugin.status,
            tools: keptTools,
          };
          if (
            jsonByteLength({ plugins: [...keptPlugins, nextEntry], truncated: true }) >
            MAX_CUSTOM_MCP_TOOL_JSON_BYTES
          ) {
            truncated = true;
            break;
          }
          keptPlugins.push(nextEntry);
        }

        return {
          plugins: keptPlugins,
          truncated,
        };
      }),
    ),

    lcx_custom_call: McpToolAccess.localChat(({ pluginId, toolName, argumentsJson }) =>
      Effect.gen(function* () {
        const context = yield* LocalChatToolContext.requireNetwork;
        const sql = yield* SqlClient.SqlClient;
        const secrets = yield* LocalChatSecrets.LocalChatSecrets;
        const confirm = yield* LocalChatConfirm.LocalChatConfirm;

        const plugin = yield* getPlugin(sql, secrets, pluginId).pipe(
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `Custom MCP plugin "${pluginId}" was not found.`,
              }),
          ),
        );

        if (plugin.kind !== "mcp") {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Plugin "${pluginId}" is not a custom Personal MCP plugin.`,
          });
        }
        if (!plugin.enabled) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: `Custom MCP plugin "${plugin.name}" is turned off. Ask the user to enable it in Plugins.`,
          });
        }

        let parsedArgs: Record<string, unknown> = {};
        if (argumentsJson !== undefined && argumentsJson.trim().length > 0) {
          const decoded = yield* decodeJsonUnknown(argumentsJson).pipe(
            Effect.mapError(
              () =>
                new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "argumentsJson must be valid JSON.",
                }),
            ),
          );
          if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "argumentsJson must decode to a JSON object.",
            });
          }
          parsedArgs = decoded as Record<string, unknown>;
        }

        const decision = yield* confirm.request({
          threadId: context.threadId,
          plugin: pluginId,
          tool: toolName,
          title: `Run ${plugin.name} tool "${toolName}"?`,
          summary: summarizeArgs(parsedArgs),
          details: {
            pluginId,
            pluginName: plugin.name,
            toolName,
            arguments: parsedArgs,
          },
        });

        if (decision !== "accepted") {
          return {
            confirmed: false,
            decision,
            pluginId,
            toolName,
            message:
              decision === "declined"
                ? `User declined running "${toolName}" on ${plugin.name}.`
                : `Confirmation expired before running "${toolName}" on ${plugin.name}.`,
          };
        }

        const result = yield* callCustomMcpTool(sql, secrets, pluginId, toolName, parsedArgs).pipe(
          Effect.mapError(mapProxyError),
        );

        let contentText = result.contentText;
        let truncated = result.truncated;
        const buildSuccess = (text: string, isTrunc: boolean) => ({
          confirmed: true as const,
          decision: "accepted",
          pluginId,
          toolName,
          isError: result.isError,
          contentText: text,
          truncated: isTrunc,
        });

        while (
          contentText.length > 0 &&
          jsonByteLength(buildSuccess(contentText, true)) > MAX_CUSTOM_MCP_TOOL_JSON_BYTES
        ) {
          const nextLen = Math.floor(contentText.length * 0.8);
          contentText = `${contentText.slice(0, nextLen)}… [truncated]`;
          truncated = true;
        }

        return buildSuccess(contentText, truncated);
      }),
    ),
  });

export const makeCustomMcpMcpLayer = () =>
  McpHttpServer.toolkitRegistration(CustomMcpToolkit, makeCustomMcpHandlers());

export const customMcpMcpLayer = makeCustomMcpMcpLayer();
