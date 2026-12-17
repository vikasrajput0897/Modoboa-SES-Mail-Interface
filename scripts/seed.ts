import fs from "node:fs";

if (fs.existsSync(".env") && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(".env");
}

import { hashPassword } from "../lib/crypto";
import { logger } from "../lib/logger";
import { disconnectPrisma, prisma } from "../lib/prisma";

async function main() {
  const email = (process.env.ADMIN_BOOTSTRAP_EMAIL ?? "admin@example.com")
    .trim()
    .toLowerCase();
  const password = process.env.ADMIN_BOOTSTRAP_PASSWORD ?? "ChangeMeNow!123";

  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true },
  });

  if (existing) {
    logger.info("seed.skipped", "Bootstrap admin already exists", { email: existing.email });
    return;
  }

  const passwordHash = await hashPassword(password);
  const created = await prisma.user.create({
    data: {
      email,
      name: "Platform Admin",
      passwordHash,
      role: "ADMIN",
      isActive: true,
    },
    select: { id: true, email: true, role: true },
  });

  logger.info("seed.completed", "Created bootstrap administrator account", {
    userId: created.id,
    email: created.email,
    role: created.role,
  });
}

main()
  .catch((err) => {
    logger.error("seed.failed", "Seed script failed", { err });
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectPrisma();
  });
