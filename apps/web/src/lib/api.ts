import type { z } from "zod";
import { supabase } from "./supabaseClient";

const API_URL = import.meta.env.VITE_API_URL;

async function authHeaders(): Promise<Record<string, string>> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session ? { Authorization: `Bearer ${session.access_token}` } : {};
}

// Backend error convention: every non-2xx response body is { error: string }.
async function errorMessage(path: string, response: Response): Promise<string> {
  try {
    const body = (await response.clone().json()) as Record<string, unknown>;
    if (typeof body.error === "string") return body.error;
  } catch {
    // not JSON
  }
  return `${path} failed: ${response.status} ${response.statusText}`;
}

// Everything except Auth/Realtime goes through the backend API (see CLAUDE.md Architecture rule 1).
export async function getJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, { headers: await authHeaders() });
  if (!response.ok) throw new Error(await errorMessage(path, response));
  return schema.parse(await response.json());
}

async function sendJson<T>(
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body: unknown,
  schema: z.ZodType<T>,
): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: { ...(await authHeaders()), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await errorMessage(path, response));
  return schema.parse(await response.json());
}

export function postJson<T>(path: string, body: unknown, schema: z.ZodType<T>): Promise<T> {
  return sendJson("POST", path, body, schema);
}

export function patchJson<T>(path: string, body: unknown, schema: z.ZodType<T>): Promise<T> {
  return sendJson("PATCH", path, body, schema);
}

export function deleteJson<T>(path: string, body: unknown, schema: z.ZodType<T>): Promise<T> {
  return sendJson("DELETE", path, body, schema);
}
