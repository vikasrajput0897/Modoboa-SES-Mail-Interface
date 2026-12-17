import { z } from "zod";

const booleanString = z
  .enum(["true", "false", "1", "0"])
  .optional()
  .transform((val) => val !== "false" && val !== "0");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  REDIS_URL: z.string().min(1).default("redis://localhost:6379"),
  ENCRYPTION_KEY: z.string().min(32, "ENCRYPTION_KEY must be a 32-byte hex or base64 key"),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),

  MODOBOA_API_URL: z.string().url("MODOBOA_API_URL must be a valid URL"),
  MODOBOA_API_TOKEN: z.string().min(1, "MODOBOA_API_TOKEN is required"),
  MODOBOA_MX_HOST: z.string().min(1).optional(),

  MODOBOA_IMAP_HOST: z.string().min(1, "MODOBOA_IMAP_HOST is required"),
  MODOBOA_IMAP_PORT: z.coerce.number().int().positive().default(993),
  MODOBOA_IMAP_TLS_REJECT_UNAUTHORIZED: booleanString,

  MODOBOA_SMTP_HOST: z.string().min(1, "MODOBOA_SMTP_HOST is required"),
  MODOBOA_SMTP_PORT: z.coerce.number().int().positive().default(587),
  MODOBOA_SMTP_SECURE: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((val) => val === "true" || val === "1"),
  MODOBOA_SMTP_TLS_REJECT_UNAUTHORIZED: booleanString,
  MODOBOA_SMTP_USER: z.string().optional().default(""),
  MODOBOA_SMTP_PASS: z.string().optional().default(""),

  AWS_REGION: z.string().min(1).default("us-east-1"),
  AWS_ACCESS_KEY_ID: z.string().min(1, "AWS_ACCESS_KEY_ID is required"),
  AWS_SECRET_ACCESS_KEY: z.string().min(1, "AWS_SECRET_ACCESS_KEY is required"),

  SEND_MODE: z.enum(["postfix_relay", "ses_direct"]).default("postfix_relay"),
  DMARC_REPORT_EMAIL: z.string().email().optional(),
  DNS_POLL_INTERVAL_MS: z.coerce.number().int().min(5000).default(60000),
  NEXT_PUBLIC_APP_NAME: z.string().default("Modoboa SES Control Plane"),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(forceRefresh = false): AppEnv {
  if (cachedEnv && !forceRefresh) {
    return cachedEnv;
  }

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}

export function getModoboaMxHost(): string {
  const mxHost = process.env.MODOBOA_MX_HOST?.trim();
  if (mxHost) return mxHost;

  const imapHost = process.env.MODOBOA_IMAP_HOST?.trim();
  if (imapHost) return imapHost;

  const apiUrl = process.env.MODOBOA_API_URL?.trim();
  if (apiUrl) {
    try {
      return new URL(apiUrl).hostname;
    } catch {
      // fall through
    }
  }
  return "mail.example.com";
}

export function getSendMode(): "postfix_relay" | "ses_direct" {
  return process.env.SEND_MODE === "ses_direct" ? "ses_direct" : "postfix_relay";
}
