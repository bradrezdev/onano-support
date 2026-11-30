import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  serverExternalPackages: ["@node-rs/argon2", "pg", "nodemailer"],
  partialPrefetching: true,
};

export default nextConfig;
