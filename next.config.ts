import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  ...(process.env.NEXT_OUTPUT_STANDALONE === "true"
    ? { output: "standalone" as const }
    : {}),
  serverExternalPackages: [
    "@prisma/adapter-pg",
    "imapflow",
    "nodemailer",
    "mailparser",
    "jsdom",
    "dompurify",
    "pg",
    "ioredis",
  ],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
