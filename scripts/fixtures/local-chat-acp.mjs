// Synthetic ACP v1 agent. No tools, network, account, or access to the app's database.
// The test owns the optional recording file. Never use it for real conversations.
import * as NodeReadline from "node:readline";
const { createInterface } = NodeReadline;
import * as NodeCrypto from "node:crypto";
const { randomUUID } = NodeCrypto;
import * as NodeFS from "node:fs";
const { appendFileSync } = NodeFS;
const [, , label = "Fixture", record] = process.argv;
const sessions = new Map(),
  pending = new Map();
const model = "fixture-" + label.toLowerCase();
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const answer = (id, result) => send({ id, result });
const write = (m) => {
  if (record) appendFileSync(record, JSON.stringify({ label, ...m }) + "\n");
};
const updated = (id, text) =>
  send({
    method: "session/update",
    params: {
      sessionId: id,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });
async function handle({ method, id, params = {} }) {
  if (method === "initialize")
    return answer(id, {
      protocolVersion: 1,
      agentCapabilities: {
        promptCapabilities: { image: label === "Delta", audio: false, embeddedContext: true },
        loadSession: false,
      },
      agentInfo: { name: label, version: "1.0.0" },
      authMethods: [],
    });
  if (method === "session/new") {
    const sessionId = randomUUID();
    sessions.set(sessionId, []);
    write({ event: "open", sessionId });
    return answer(id, {
      sessionId,
      models: {
        currentModelId: model,
        availableModels: [{ modelId: model, name: "Fixture " + label }],
      },
    });
  }
  if (method === "session/set_model" || method === "session/set_config_option")
    return answer(id, {});
  if (method === "session/cancel") {
    pending.get(params.sessionId)?.();
    return;
  }
  if (method === "session/prompt") {
    const history = sessions.get(params.sessionId);
    if (!history) return send({ id, error: { code: -32602, message: "Unknown fixture session" } });
    const text = params.prompt.map((b) => b.text ?? "").join("\n");
    history.push(text);
    write({
      event: "prompt",
      sessionId: params.sessionId,
      images: params.prompt.filter((b) => b.type === "image").length,
      text,
    });
    if (/BENCH-FIXTURE-\d{3}$/.test(text)) {
      const key = text.match(/BENCH-FIXTURE-\d{3}$/)[0];
      updated(
        params.sessionId,
        key +
          " synthetic response\n\n" +
          Array.from(
            { length: 20 },
            (_, i) => "- Sample paragraph " + (i + 1) + ": body text for scroll and search timing.",
          ).join("\n"),
      );
      return answer(id, { stopReason: "end_turn" });
    }
    if (text.endsWith("HOLD-FIXTURE")) {
      updated(params.sessionId, "Fixture partial");
      await new Promise((done) => pending.set(params.sessionId, done));
      pending.delete(params.sessionId);
      return answer(id, { stopReason: "cancelled" });
    }
    if (text.endsWith("DISCONNECT-FIXTURE")) {
      updated(params.sessionId, "Partial before disconnect");
      // Only the disposable fixture process exits; the desktop and other agents stay up.
      setTimeout(() => process.exit(2), 350);
      return;
    }
    if (text.endsWith("FAIL-QUOTA"))
      return send({
        id,
        error: { code: -32000, message: "Synthetic quota exhausted. Reset at 23:59 UTC." },
      });
    updated(params.sessionId, "Receipt " + label + ": ");
    updated(
      params.sessionId,
      history.join("\n").includes("VIOLET-802")
        ? "VIOLET-802"
        : history.join("\n").includes("ORCHID-749")
          ? "ORCHID-749"
          : "ready",
    );
    return answer(id, { stopReason: "end_turn" });
  }
  if (id !== undefined) send({ id, error: { code: -32601, message: "Method not supported" } });
}
createInterface({ input: process.stdin }).on("line", (line) => {
  try {
    void handle(JSON.parse(line)).catch(() => (process.exitCode = 1));
  } catch {
    process.exitCode = 1;
  }
});
