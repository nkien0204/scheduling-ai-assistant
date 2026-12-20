// Shared fetch-mocking helper for component tests that go through ../lib/api.ts.
import { vi } from "vitest";

export type Route = { method: string; match: (url: string) => boolean; respond: () => Response };

export function jsonResponse(body: unknown, status = 200): Response {
  const response = {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 200 && status < 300 ? "OK" : "Error",
    json: async () => body,
    clone() {
      return response;
    },
  };
  return response as unknown as Response;
}

export function installFetchMock(routes: Route[]) {
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const route = routes.find((r) => r.method === method && r.match(url));
    if (!route) throw new Error(`No mock route for ${method} ${url}`);
    return route.respond();
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
