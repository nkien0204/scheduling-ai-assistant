import app from "../src/app.js";

// Vercel's Node.js runtime detects a fetch-style handler from an exported
// `{ fetch }` object, not a bare function — @hono/vercel's `handle()` returns
// a bare function, which Vercel then calls with the legacy (req, res)
// convention instead, feeding Hono a raw IncomingMessage it can't handle
// (hence "this.raw.headers.get is not a function"). Hono's own app.fetch
// already matches the Web fetch signature Vercel wants, so no adapter is
// needed at all.
export default { fetch: app.fetch };
