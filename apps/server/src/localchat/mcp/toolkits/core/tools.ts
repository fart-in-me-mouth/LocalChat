import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../../../mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../../../../orchestration-v2/ThreadManagementService.ts";
import * as LocalChatConfirm from "../../../LocalChatConfirm.ts";
import * as LocalChatEvents from "../../../LocalChatEvents.ts";

/**
 * What every LocalChat tool shares; a feature's tools add their own services after these.
 * @public
 */
export const localChatTool = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SqlClient.SqlClient,
    LocalChatEvents.LocalChatEvents,
    LocalChatConfirm.LocalChatConfirm,
  ],
};

const PingTool = Tool.make("lc_ping", {
  ...localChatTool,
  description: "Check that LocalChat tools work. Returns a code for the given nonce.",
  parameters: Schema.Struct({ nonce: Schema.String.check(Schema.isMaxLength(200)) }),
  success: Schema.Struct({ result: Schema.String }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CoreToolkit = Toolkit.make(PingTool);

const ConfirmTestTool = Tool.make("lc_confirm_test", {
  ...localChatTool,
  description:
    "Release test only. Asks the user to confirm and returns their decision: accepted, declined or expired.",
  parameters: Schema.Struct({
    label: Schema.String.check(Schema.isMaxLength(200)),
    ttlSeconds: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 120 })),
    ),
  }),
  success: Schema.Struct({ decision: Schema.String }),
})
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const SmokeToolkit = Toolkit.make(ConfirmTestTool);
