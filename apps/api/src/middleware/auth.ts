import type { MiddlewareHandler } from "hono";
import { getAnonClient } from "../lib/supabase.js";

export type AuthedUser = { id: string; email: string | null };

declare module "hono" {
  interface ContextVariableMap {
    user: AuthedUser;
  }
}

// Every page except sign-in requires a session (F1). Protected routes use this.
export const requireAuth: MiddlewareHandler = async (c, next) => {
  const header = c.req.header("Authorization");
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
  if (!token) return c.json({ error: "Missing bearer token" }, 401);

  const { data, error } = await getAnonClient().auth.getUser(token);
  if (error || !data.user) return c.json({ error: "Invalid or expired session" }, 401);

  c.set("user", { id: data.user.id, email: data.user.email ?? null });
  await next();
};
