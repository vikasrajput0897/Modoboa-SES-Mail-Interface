type LogLevel = "debug" | "info" | "warn" | "error";

const REDACT_KEYS = new Set([
  "password",
  "pass",
  "secret",
  "token",
  "apikey",
  "api_key",
  "authorization",
  "encryptedimappassword",
  "imappassword",
  "aws_secret_access_key",
  "encryption_key",
  "auth_secret",
]);

function redactValue(key: string, value: unknown): unknown {
  if (REDACT_KEYS.has(key.toLowerCase())) {
    return "[REDACTED]";
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      item && typeof item === "object" ? redactObject(item as Record<string, unknown>) : item,
    );
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      stack: process.env.NODE_ENV === "production" ? undefined : value.stack,
    };
  }
  if (value && typeof value === "object") {
    return redactObject(value as Record<string, unknown>);
  }
  return value;
}

function redactObject(obj: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(obj)) {
    result[key] = redactValue(key, val);
  }
  return result;
}

export interface LogContext {
  component?: string;
  requestId?: string;
  userId?: string;
  [key: string]: unknown;
}

function writeLog(
  level: LogLevel,
  event: string,
  message: string,
  meta: Record<string, unknown> = {},
): void {
  const payload = {
    timestamp: new Date().toISOString(),
    level,
    event,
    message,
    ...redactObject(meta),
  };
  const line = JSON.stringify(payload);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export class StructuredLogger {
  private readonly baseContext: LogContext;

  constructor(baseContext: LogContext = {}) {
    this.baseContext = baseContext;
  }

  child(context: LogContext): StructuredLogger {
    return new StructuredLogger({ ...this.baseContext, ...context });
  }

  debug(event: string, message: string, meta?: Record<string, unknown>): void {
    if (process.env.NODE_ENV === "production" && process.env.LOG_LEVEL !== "debug") {
      return;
    }
    writeLog("debug", event, message, { ...this.baseContext, ...meta });
  }

  info(event: string, message: string, meta?: Record<string, unknown>): void {
    writeLog("info", event, message, { ...this.baseContext, ...meta });
  }

  warn(event: string, message: string, meta?: Record<string, unknown>): void {
    writeLog("warn", event, message, { ...this.baseContext, ...meta });
  }

  error(event: string, message: string, meta?: Record<string, unknown>): void {
    writeLog("error", event, message, { ...this.baseContext, ...meta });
  }
}

export const logger = new StructuredLogger({ service: "modoboa-ses-dashboard" });
