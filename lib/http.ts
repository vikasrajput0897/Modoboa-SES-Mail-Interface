import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { logger } from "./logger";

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function jsonOk<T>(data: T, status = 200, headers?: Record<string, string>): NextResponse {
  return NextResponse.json(data, { status, headers });
}

export function handleApiError(
  err: unknown,
  event = "api.error",
  extraHeaders?: Record<string, string>,
): NextResponse {
  if (err instanceof AppError) {
    if (err.status >= 500) {
      logger.error(event, err.message, { code: err.code, details: err.details });
    } else {
      logger.warn(event, err.message, { code: err.code, status: err.status });
    }
    return NextResponse.json(
      {
        error: {
          code: err.code,
          message: err.message,
          details: err.details,
        },
      },
      { status: err.status, headers: extraHeaders },
    );
  }

  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
          details: err.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
      },
      { status: 400, headers: extraHeaders },
    );
  }

  const message = err instanceof Error ? err.message : "Unexpected internal server error";
  logger.error(event, message, { err });

  const isDbUnreachable =
    message.includes("Can't reach database server") ||
    message.includes("ECONNREFUSED") ||
    (err instanceof Error && err.name === "PrismaClientInitializationError");

  if (isDbUnreachable) {
    return NextResponse.json(
      {
        error: {
          code: "DATABASE_UNREACHABLE",
          message: "Database connection is temporarily unavailable. Please retry shortly.",
        },
      },
      { status: 503, headers: extraHeaders },
    );
  }

  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: process.env.NODE_ENV === "production" ? "Internal server error" : message,
      },
    },
    { status: 500, headers: extraHeaders },
  );
}
