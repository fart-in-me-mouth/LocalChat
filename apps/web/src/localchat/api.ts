/** A request to the local server's LocalChat API (`/api/localchat/...`), which answers only this app's own page. */
export function lcFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("X-Local-Chat", "api");
  if (typeof init.body === "string" && !headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  return fetch(path, { credentials: "same-origin", ...init, headers });
}

export function lcPost(path: string, body: unknown): Promise<Response> {
  return lcFetch(path, { method: "POST", body: JSON.stringify(body) });
}
