import dns from "node:dns";
import net from "node:net";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { logger } from "@/lib/logger";

const PUBLIC_DNS_SERVERS = ["1.1.1.1", "8.8.8.8"];

/**
 * Falls back to public DNS resolvers when the local OS resolver refuses
 * cloud PostgreSQL pooler lookups (e.g., restrictive hotspot/ISP DNS),
 * while preserving the original hostname for TLS SNI and verify-full checks.
 */
function lookupWithPublicDnsFallback(
  hostname: string,
  options: dns.LookupOptions,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | dns.LookupAddress[],
    family?: number,
  ) => void,
): void {
  dns.lookup(hostname, options, (osErr, address, family) => {
    if (!osErr) {
      callback(null, address, family);
      return;
    }

    const resolver = new dns.Resolver();
    resolver.setServers(PUBLIC_DNS_SERVERS);

    const resolveFallback =
      options.family === 6
        ? (
            cb: (
              err: NodeJS.ErrnoException | null,
              addrs: string[],
              fam: 4 | 6,
            ) => void,
          ) => resolver.resolve6(hostname, (e6, addrs) => cb(e6, addrs ?? [], 6))
        : (
            cb: (
              err: NodeJS.ErrnoException | null,
              addrs: string[],
              fam: 4 | 6,
            ) => void,
          ) =>
            resolver.resolve4(hostname, (e4, addrs) => {
              if (!e4 && addrs.length > 0) {
                cb(null, addrs, 4);
                return;
              }
              if (options.family === 4) {
                cb(e4, [], 4);
                return;
              }
              resolver.resolve6(hostname, (e6, addrs6) =>
                cb(e6 ?? e4, addrs6 ?? [], 6),
              );
            });

    resolveFallback((fallbackErr, addrs, fam) => {
      if (fallbackErr || addrs.length === 0) {
        callback(osErr, options.all ? [] : "", fam);
        return;
      }
      if (options.all) {
        callback(
          null,
          addrs.map((addr) => ({ address: addr, family: fam })),
        );
        return;
      }
      callback(null, addrs[0], fam);
    });
  });
}

function createPostgresSocket(): net.Socket {
  const socket = new net.Socket();
  const origConnect = socket.connect.bind(socket);
  socket.connect = ((
    portOrOptions: number | net.SocketConnectOpts,
    hostOrCb?: string | (() => void),
    cb?: () => void,
  ) => {
    if (typeof portOrOptions === "number" && typeof hostOrCb === "string") {
      return origConnect(
        {
          port: portOrOptions,
          host: hostOrCb,
          lookup: lookupWithPublicDnsFallback,
        },
        cb,
      );
    }
    if (typeof portOrOptions === "object" && portOrOptions !== null) {
      return origConnect(
        {
          ...portOrOptions,
          lookup:
            "lookup" in portOrOptions && portOrOptions.lookup
              ? portOrOptions.lookup
              : lookupWithPublicDnsFallback,
        },
        typeof hostOrCb === "function" ? hostOrCb : cb,
      );
    }
    return origConnect(portOrOptions as never, hostOrCb as never, cb);
  }) as typeof socket.connect;
  return socket;
}

declare global {
  var __modoboaPrismaPool: Pool | undefined;
  var __modoboaPrismaClient: PrismaClient | undefined;
}

export function getPool(): Pool {
  if (!globalThis.__modoboaPrismaPool) {
    const connectionString = process.env.DATABASE_URL?.trim();
    if (!connectionString) {
      throw new Error("DATABASE_URL environment variable is not configured");
    }

    const pool = new Pool({
      connectionString,
      max: 15,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
      stream: createPostgresSocket,
    });

    pool.on("error", (err) => {
      logger.error("db.pool.error", "Unexpected PostgreSQL pool error", { err });
    });

    globalThis.__modoboaPrismaPool = pool;
  }
  return globalThis.__modoboaPrismaPool;
}

function resolvePrismaClient(): PrismaClient {
  if (!globalThis.__modoboaPrismaClient) {
    const adapter = new PrismaPg(getPool());
    globalThis.__modoboaPrismaClient = new PrismaClient({ adapter });
  }
  return globalThis.__modoboaPrismaClient;
}

export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const client = resolvePrismaClient();
    const value = Reflect.get(client, prop);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

export async function disconnectPrisma(): Promise<void> {
  if (globalThis.__modoboaPrismaClient) {
    await globalThis.__modoboaPrismaClient.$disconnect();
    globalThis.__modoboaPrismaClient = undefined;
  }
  if (globalThis.__modoboaPrismaPool) {
    await globalThis.__modoboaPrismaPool.end();
    globalThis.__modoboaPrismaPool = undefined;
  }
}
