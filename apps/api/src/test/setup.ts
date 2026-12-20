// Test-only env. Real values are never read from here (CLAUDE.md "Secrets and data").
process.env.CONNECTION_TOKEN_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.API_PUBLIC_URL ??= "https://api.example.test";
