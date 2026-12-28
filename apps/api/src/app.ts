import { Hono } from "hono";
import { cors } from "hono/cors";
import { healthResponseSchema, meResponseSchema } from "@scheduling/shared";
import { chatRouter } from "./routes/chat.js";
import { connectionsRouter } from "./routes/connections.js";
import { scheduleItemsRouter } from "./routes/schedule-items.js";
import { webhooksRouter } from "./routes/webhooks.js";
import { requireAuth } from "./middleware/auth.js";

const app = new Hono();

app.use(
  "/api/*",
  cors({
    origin: (process.env.WEB_ORIGIN ?? "http://localhost:5173").split(","),
    allowHeaders: ["Authorization", "Content-Type"],
  }),
);

app.get("/api/health", (c) => {
  const body = healthResponseSchema.parse({ status: "ok", time: new Date().toISOString() });
  return c.json(body);
});

app.get("/api/me", requireAuth, (c) => {
  const user = c.get("user");
  const body = meResponseSchema.parse({ id: user.id, email: user.email });
  return c.json(body);
});

app.route("/api/connections", connectionsRouter);
app.route("/api/schedule-items", scheduleItemsRouter);
app.route("/api/chat", chatRouter);
// Zalo calls this directly (no bearer token); verified via its own per-connection secret.
app.route("/api/webhooks", webhooksRouter);

export default app;
