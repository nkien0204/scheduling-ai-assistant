// Covers the fetch wrapper every route goes through: auth header attachment,
// the backend's { error: string } convention (see CLAUDE.md Architecture rule 1),
// and the non-JSON error fallback.
import { afterEach, describe, expect, it, vi } from "vitest";
import { healthResponseSchema } from "@scheduling/shared";
import { deleteJson, getJson, patchJson, postJson } from "./api";
import { jsonResponse } from "../test/fetch-mock";

const getSession = vi.fn();
vi.mock("./supabaseClient", () => ({
  supabase: { auth: { getSession: () => getSession() } },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  getSession.mockReset();
});

describe("getJson", () => {
  it("sends no Authorization header when there is no session", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ status: "ok", time: "2026-12-19T00:00:00Z" }));
    vi.stubGlobal("fetch", fetchMock);

    await getJson("/api/health", healthResponseSchema);

    const [, init] = fetchMock.mock.calls[0]!;
    expect(init!.headers).toEqual({});
  });

  it("attaches a bearer token from the session", async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: "a-token" } } });
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ status: "ok", time: "2026-12-19T00:00:00Z" }));
    vi.stubGlobal("fetch", fetchMock);

    await getJson("/api/health", healthResponseSchema);

    const [, init] = fetchMock.mock.calls[0]!;
    expect(init!.headers).toEqual({ Authorization: "Bearer a-token" });
  });

  it("parses a successful response with the given schema", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ status: "ok", time: "2026-12-19T00:00:00Z" })));

    const result = await getJson("/api/health", healthResponseSchema);

    expect(result).toEqual({ status: "ok", time: "2026-12-19T00:00:00Z" });
  });

  it("throws the backend's error message on a non-2xx JSON body", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: "Connection not found" }, 404)));

    await expect(getJson("/api/connections/missing", healthResponseSchema)).rejects.toThrow("Connection not found");
  });

  it("falls back to status text when the error body is not JSON", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    const notJson = {
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      clone() {
        return notJson;
      },
      json: async () => {
        throw new Error("not JSON");
      },
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(notJson));

    await expect(getJson("/api/health", healthResponseSchema)).rejects.toThrow(
      "/api/health failed: 500 Internal Server Error",
    );
  });
});

describe("postJson / patchJson / deleteJson", () => {
  it("sends the method, Content-Type and JSON body together with the auth header", async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: "a-token" } } });
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ status: "ok", time: "2026-12-19T00:00:00Z" }));
    vi.stubGlobal("fetch", fetchMock);

    await postJson("/api/connections", { platform: "zalo", botToken: "t" }, healthResponseSchema);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toContain("/api/connections");
    expect(init!.method).toBe("POST");
    expect(init!.headers).toEqual({ Authorization: "Bearer a-token", "Content-Type": "application/json" });
    expect(init!.body).toBe(JSON.stringify({ platform: "zalo", botToken: "t" }));
  });

  it("patchJson and deleteJson use their own HTTP method", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ status: "ok", time: "2026-12-19T00:00:00Z" }));
    vi.stubGlobal("fetch", fetchMock);

    await patchJson("/api/connections/1", { botToken: "t" }, healthResponseSchema);
    await deleteJson("/api/connections/1", { keepScheduleItems: true }, healthResponseSchema);

    expect(fetchMock.mock.calls[0]![1]!.method).toBe("PATCH");
    expect(fetchMock.mock.calls[1]![1]!.method).toBe("DELETE");
  });

  it("omits the request body entirely when none is given", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ status: "ok", time: "2026-12-19T00:00:00Z" }));
    vi.stubGlobal("fetch", fetchMock);

    await postJson("/api/connections", undefined, healthResponseSchema);

    expect(fetchMock.mock.calls[0]![1]!.body).toBeUndefined();
  });

  it("throws the backend's error message on a non-2xx response", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: "Zalo rejected the bot token" }, 422)));

    await expect(postJson("/api/connections", { platform: "zalo", botToken: "bad" }, healthResponseSchema)).rejects.toThrow(
      "Zalo rejected the bot token",
    );
  });
});
