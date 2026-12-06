import { describe, expect, it } from "@effect/vitest";

import {
  SafeFetchError,
  extractReadableHtml,
  isPrivateIp,
  safeFetchJson,
  safeFetchRaw,
  safeFetchText,
  type SafeFetchLookup,
  type SafeFetchTransport,
} from "./safeFetch.ts";

const publicLookup: SafeFetchLookup = async () => [{ address: "93.184.216.34", family: 4 }];

async function expectSafeFetchError(
  promise: Promise<unknown>,
  expectedCode: SafeFetchError["code"],
): Promise<SafeFetchError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SafeFetchError);
    const err = error as SafeFetchError;
    expect(err.code).toBe(expectedCode);
    return err;
  }
  return expect.unreachable(`Expected SafeFetchError(${expectedCode}), but resolved`);
}

describe("safeFetch SSRF protection", () => {
  it("blocks private, loopback, link-local, CGNAT, ULA, multicast, and IPv4-mapped IPv6 addresses", () => {
    const blocked = [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "10.255.255.255",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "100.127.255.254",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "[::1]",
      "::",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.5",
      "::ffff:192.168.0.1",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "fe80::1%eth0",
      "ff02::1",
      "64:ff9b::127.0.0.1",
      "2002:7f00:0001::1",
      "not-an-ip",
      "",
    ];

    for (const ip of blocked) {
      expect(isPrivateIp(ip), `expected ${ip} to be private/blocked`).toBe(true);
    }
  });

  it("allows globally routable public IPv4 and IPv6 addresses", () => {
    const allowed = [
      "1.1.1.1",
      "8.8.8.8",
      "93.184.216.34",
      "172.15.255.255",
      "172.32.0.1",
      "100.63.255.255",
      "100.128.0.1",
      "2606:2800:220:1:248:1893:25c8:1946",
      "2001:4860:4860::8888",
      "::ffff:93.184.216.34",
    ];

    for (const ip of allowed) {
      expect(isPrivateIp(ip), `expected ${ip} to be public/allowed`).toBe(false);
    }
  });

  it("rejects non-http(s) schemes and private IP URLs before invoking transport", async () => {
    let called = false;
    const transport: SafeFetchTransport = async () => {
      called = true;
      return { status: 200, headers: {}, body: new Uint8Array() };
    };

    await expectSafeFetchError(safeFetchRaw("file:///etc/passwd", { transport }), "invalid_url");
    await expectSafeFetchError(
      safeFetchRaw("ftp://example.com/file.txt", { transport }),
      "invalid_url",
    );
    await expectSafeFetchError(
      safeFetchRaw("http://user:pass@example.com/", { transport }),
      "invalid_url",
    );

    const blockedUrls = [
      "http://127.0.0.1:3773/api/localchat/plugins",
      "http://[::1]:3773/",
      "http://[::ffff:127.0.0.1]/",
      "http://localhost:3773/",
      "http://sub.localhost/",
      "http://10.0.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://100.64.0.1/",
      "http://192.168.1.1/",
      "http://[fc00::1]/",
    ];
    for (const url of blockedUrls) {
      await expectSafeFetchError(safeFetchRaw(url, { transport }), "blocked_ip");
    }

    expect(called).toBe(false);
  });

  it("rejects hostnames when ANY resolved DNS record is private", async () => {
    let called = false;
    await expectSafeFetchError(
      safeFetchRaw("https://mixed.example.com/", {
        lookup: async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "127.0.0.1", family: 4 },
        ],
        transport: async () => {
          called = true;
          return { status: 200, headers: {}, body: new Uint8Array() };
        },
      }),
      "blocked_ip",
    );
    expect(called).toBe(false);
  });

  it("blocks redirects to localhost, private IPs, and DNS-rebound hosts", async () => {
    const visited: string[] = [];

    const redirectToLoopback: SafeFetchTransport = async (req) => {
      visited.push(req.url.toString());
      return {
        status: 302,
        headers: { location: "http://127.0.0.1:3773/secret" },
        body: new Uint8Array(),
      };
    };

    await expectSafeFetchError(
      safeFetchRaw("https://example.com/start", {
        lookup: publicLookup,
        transport: redirectToLoopback,
      }),
      "blocked_ip",
    );
    expect(visited).toEqual(["https://example.com/start"]);

    // DNS rebinding on second hop: hostname resolves to cloud metadata IP
    const hops: string[] = [];
    await expectSafeFetchError(
      safeFetchRaw("https://example.com/hop1", {
        lookup: async (host) =>
          host === "rebind.example.com"
            ? [{ address: "169.254.169.254", family: 4 }]
            : [{ address: "93.184.216.34", family: 4 }],
        transport: async (req) => {
          hops.push(req.url.toString());
          return {
            status: 301,
            headers: { location: "https://rebind.example.com/metadata" },
            body: new Uint8Array(),
          };
        },
      }),
      "blocked_ip",
    );
    expect(hops).toEqual(["https://example.com/hop1"]);
  });

  it("enforces maxRedirects and strips Authorization headers across origins", async () => {
    const seenAuth: Array<string | undefined> = [];
    const result = await safeFetchJson<{ ok: boolean }>("https://origin-a.example.com/start", {
      headers: { Authorization: "Bearer secret-token" },
      lookup: publicLookup,
      transport: async (req) => {
        seenAuth.push(req.headers.authorization);
        if (req.url.hostname === "origin-a.example.com") {
          return {
            status: 302,
            headers: { location: "https://origin-b.example.com/final" },
            body: new Uint8Array(),
          };
        }
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: new TextEncoder().encode(JSON.stringify({ ok: true })),
        };
      },
    });
    expect(result.data).toEqual({ ok: true });
    expect(seenAuth).toEqual(["Bearer secret-token", undefined]);

    let hopCounter = 0;
    await expectSafeFetchError(
      safeFetchRaw("https://loop.example.com/0", {
        maxRedirects: 2,
        lookup: publicLookup,
        transport: async (req) => ({
          status: 302,
          headers: { location: `${req.url.origin}/next-${++hopCounter}` },
          body: new Uint8Array(),
        }),
      }),
      "too_many_redirects",
    );
  });

  it("enforces maxBytes size cap", async () => {
    const oversized = new Uint8Array(2048);
    await expectSafeFetchError(
      safeFetchRaw("https://example.com/big", {
        maxBytes: 1024,
        lookup: publicLookup,
        transport: async () => ({
          status: 200,
          headers: { "content-type": "text/plain" },
          body: oversized,
        }),
      }),
      "too_large",
    );
  });

  it("extracts readable text and title from HTML while stripping scripts, styles, nav, and footer", async () => {
    const html = `<!doctype html>
      <html>
        <head>
          <title>LocalChat &amp; Guide</title>
          <style>body { color: red; }</style>
        </head>
        <body>
          <nav><a href="/home">Navigation Link</a></nav>
          <script>window.__secret = "never show";</script>
          <noscript>Enable JS</noscript>
          <svg><text>SVG noise</text></svg>
          <main>
            <h1>Welcome Heading</h1>
            <p>First paragraph with <a href="/docs">Docs</a> and &ldquo;quotes&rdquo;.</p>
            <ul>
              <li>Item one</li>
              <li>Item two</li>
            </ul>
          </main>
          <footer>Copyright 2026</footer>
        </body>
      </html>`;

    const extracted = extractReadableHtml(html, "https://example.com/guide");
    expect(extracted.title).toBe("LocalChat & Guide");
    expect(extracted.text).toContain("# Welcome Heading");
    expect(extracted.text).toContain("[Docs](https://example.com/docs)");
    expect(extracted.text).toContain("- Item one");
    expect(extracted.text).toContain("- Item two");
    expect(extracted.text).not.toContain("Navigation Link");
    expect(extracted.text).not.toContain("never show");
    expect(extracted.text).not.toContain("color: red");
    expect(extracted.text).not.toContain("Enable JS");
    expect(extracted.text).not.toContain("SVG noise");
    expect(extracted.text).not.toContain("Copyright 2026");

    const fetched = await safeFetchText("https://example.com/guide", {
      lookup: publicLookup,
      transport: async () => ({
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: new TextEncoder().encode(html),
      }),
    });
    expect(fetched.title).toBe("LocalChat & Guide");
    expect(fetched.mime).toBe("text/html");
    expect(fetched.text).toContain("# Welcome Heading");
    expect(fetched.bytes).toBeGreaterThan(0);
  });
});
