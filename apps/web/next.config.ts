import type { NextConfig } from "next";
import path from "node:path";

const config: NextConfig = {
  outputFileTracingRoot: path.join(__dirname, "../.."),
  serverExternalPackages: ["pg"],
  allowedDevOrigins: ["172.25.96.1"],
};
export default config;