import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import * as schema from "@/db/schema"
import { db } from "@/db"; // your drizzle instance

/**
 * Better Auth needs to know the public URL of the app so it can build OAuth
 * callback URLs and reject requests from unknown origins.
 *
 * - Production and local dev: use BETTER_AUTH_URL (falls back to NEXT_PUBLIC_APP_URL).
 * - Vercel preview deploys: each one gets its own URL, so use VERCEL_URL there.
 *   Otherwise a preview would think it lives at the production URL and reject
 *   its own sign-in requests as coming from an untrusted origin.
 */
const isVercelPreview = process.env.VERCEL_ENV === "preview" && !!process.env.VERCEL_URL;

const baseURL = isVercelPreview
  ? `https://${process.env.VERCEL_URL}`
  : process.env.BETTER_AUTH_URL || process.env.NEXT_PUBLIC_APP_URL;

// Origins allowed to call the auth endpoints. Empty values are dropped.
const trustedOrigins = [
  baseURL,
  process.env.BETTER_AUTH_URL,
  process.env.NEXT_PUBLIC_APP_URL,
  process.env.VERCEL_URL && `https://${process.env.VERCEL_URL}`,
  process.env.VERCEL_BRANCH_URL && `https://${process.env.VERCEL_BRANCH_URL}`,
].filter((origin): origin is string => !!origin);

export const auth = betterAuth({
  // Signs session cookies. Without it Better Auth falls back to a public default secret.
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL,
  trustedOrigins,
  socialProviders: {
    github: {
      clientId: process.env.GITHUB_CLIENT_ID as string,
      clientSecret: process.env.GITHUB_CLIENT_SECRET as string,
    }, google: {
      clientId: process.env.GOOGLE_CLIENT_ID as string,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET as string,
    }
  },
  emailAndPassword: {
    enabled: true,
  },
  database: drizzleAdapter(db, {
    provider: "pg",
    schema
  })
});
