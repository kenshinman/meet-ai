/**
 * Checks every external service this app depends on and reports which
 * credentials work. Run with: npm run check:env
 *
 * Each check makes the cheapest possible request to the real service:
 *  - Neon:   runs `select 1`, then looks for the tables Better Auth needs.
 *  - GitHub/Google OAuth: trades a fake auth code for a token. A "bad code"
 *    error means the client ID and secret were accepted; an "invalid client"
 *    error means they were not.
 *  - Stream: fetches the app settings with the API key and secret.
 *  - OpenAI: lists models with the API key.
 *
 * Nothing is written anywhere and no secrets are printed.
 */
import "dotenv/config";
import { neon } from "@neondatabase/serverless";
import { StreamClient } from "@stream-io/node-sdk";

type Result = { ok: boolean; detail: string };
type Check = { name: string; vars: string[]; run: () => Promise<Result> };

const env = (key: string) => process.env[key]?.trim() ?? "";

// Turn any thrown error into a short readable message.
const describe = (err: unknown) =>
  err instanceof Error ? err.message.split("\n")[0] : String(err);

const checks: Check[] = [
  {
    name: "Better Auth secret",
    vars: ["BETTER_AUTH_SECRET"],
    run: async () =>
      env("BETTER_AUTH_SECRET").length >= 32
        ? { ok: true, detail: "set" }
        : { ok: true, detail: "set, but short. Consider a longer one (openssl rand -base64 32)" },
  },
  {
    name: "Better Auth URL",
    vars: ["BETTER_AUTH_URL", "NEXT_PUBLIC_APP_URL"],
    run: async () => {
      const authUrl = env("BETTER_AUTH_URL").replace(/\/$/, "");
      const appUrl = env("NEXT_PUBLIC_APP_URL").replace(/\/$/, "");
      try {
        new URL(authUrl);
      } catch {
        return { ok: false, detail: `BETTER_AUTH_URL is not a valid URL: "${authUrl}"` };
      }
      if (authUrl !== appUrl)
        return { ok: false, detail: `BETTER_AUTH_URL (${authUrl}) and NEXT_PUBLIC_APP_URL (${appUrl}) should match` };
      return { ok: true, detail: authUrl };
    },
  },
  {
    name: "Neon database",
    vars: ["DATABASE_URL"],
    run: async () => {
      const sql = neon(env("DATABASE_URL"));
      await sql`select 1`;
      // Better Auth stores logins in these tables. If any are missing,
      // the database is new or empty and `npm run db:push` will create them.
      const rows = await sql`
        select table_name from information_schema.tables
        where table_schema = 'public'
          and table_name in ('user', 'session', 'account', 'verification')`;
      const found = rows.map((r) => r.table_name as string);
      const missing = ["user", "session", "account", "verification"].filter(
        (t) => !found.includes(t),
      );
      return missing.length
        ? { ok: false, detail: `connected, but missing tables: ${missing.join(", ")}. Run npm run db:push` }
        : { ok: true, detail: "connected, auth tables present" };
    },
  },
  {
    name: "GitHub OAuth",
    vars: ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"],
    run: async () => {
      const res = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({
          client_id: env("GITHUB_CLIENT_ID"),
          client_secret: env("GITHUB_CLIENT_SECRET"),
          code: "fake-code-for-credential-check",
        }),
      });
      const body = (await res.json()) as { error?: string };
      if (body.error === "bad_verification_code") return { ok: true, detail: "client ID and secret accepted" };
      if (res.status === 404) return { ok: false, detail: "client ID not found (OAuth app deleted or ID wrong)" };
      return { ok: false, detail: body.error ?? `unexpected response (HTTP ${res.status})` };
    },
  },
  {
    name: "Google OAuth",
    vars: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    run: async () => {
      const res = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: env("GOOGLE_CLIENT_ID"),
          client_secret: env("GOOGLE_CLIENT_SECRET"),
          code: "fake-code-for-credential-check",
          grant_type: "authorization_code",
          redirect_uri: `${env("BETTER_AUTH_URL") || env("NEXT_PUBLIC_APP_URL") || "http://localhost:3000"}/api/auth/callback/google`,
        }),
      });
      const body = (await res.json()) as { error?: string; error_description?: string };
      if (body.error === "invalid_grant") return { ok: true, detail: "client ID and secret accepted" };
      return { ok: false, detail: [body.error, body.error_description].filter(Boolean).join(": ") };
    },
  },
  {
    name: "Stream Video",
    vars: ["NEXT_PUBLIC_STREAM_VIDEO_API_KEY", "STREAM_VIDEO_SECRET_KEY"],
    run: async () => {
      const client = new StreamClient(env("NEXT_PUBLIC_STREAM_VIDEO_API_KEY"), env("STREAM_VIDEO_SECRET_KEY"));
      const app = await client.getApp();
      return { ok: true, detail: `connected to app "${app.app.name}"` };
    },
  },
  {
    name: "OpenAI",
    vars: ["OPEN_AI_API_KEY"],
    run: async () => {
      const res = await fetch("https://api.openai.com/v1/models", {
        headers: { Authorization: `Bearer ${env("OPEN_AI_API_KEY")}` },
      });
      if (res.ok) return { ok: true, detail: "key accepted" };
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      return { ok: false, detail: `HTTP ${res.status}: ${body.error?.message ?? "rejected"}` };
    },
  },
];

async function main() {
  console.log("Checking services...\n");
  let failures = 0;

  // Run every check in parallel; one failure shouldn't stop the others.
  const results = await Promise.all(
    checks.map(async (check): Promise<Result> => {
      const missing = check.vars.filter((v) => !env(v));
      if (missing.length) return { ok: false, detail: `not set: ${missing.join(", ")}` };
      try {
        return await check.run();
      } catch (err) {
        return { ok: false, detail: describe(err) };
      }
    }),
  );

  checks.forEach((check, i) => {
    const { ok } = results[i];
    const detail = results[i].detail.replace(/\s+/g, " ").trim();
    if (!ok) failures++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${check.name.padEnd(20)} ${detail}`);
  });

  console.log(failures ? `\n${failures} check(s) failed.` : "\nAll checks passed.");
  process.exit(failures ? 1 : 0);
}

main();
