import { describe, expect, it } from "vite-plus/test";

import { readServerSentEvents } from "./events";

const collect = async (chunks: readonly Uint8Array[]) => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  const events: string[] = [];
  for await (const data of readServerSentEvents(stream)) events.push(data);
  return events;
};

const text = (...chunks: readonly string[]) =>
  chunks.map((chunk) => new TextEncoder().encode(chunk));

describe("readServerSentEvents", () => {
  it("yields each data payload and skips heartbeat comments", async () => {
    expect(
      await collect(text(': ping\n\ndata: {"seq":1}\n\n', 'data: {"seq":2}\n\n: ping\n\n')),
    ).toEqual(['{"seq":1}', '{"seq":2}']);
  });

  it("joins an event split across chunks, including inside a character", async () => {
    const [bytes] = text('data: {"t":"é✓"}\r\n\r\ndata: {"seq":3}\n\n');
    expect(await collect([bytes!.slice(0, 13), bytes!.slice(13, 30), bytes!.slice(30)])).toEqual([
      '{"t":"é✓"}',
      '{"seq":3}',
    ]);
  });

  it("drops an event the stream ended in the middle of", async () => {
    expect(await collect(text('data: {"seq":1}\n\ndata: {"se'))).toEqual(['{"seq":1}']);
  });
});
