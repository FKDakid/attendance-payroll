import { defineConfig } from "vitest/config";
import path from "node:path";
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      // Use the engine source directly in tests so no build step is needed.
      "attendance-payroll-engine": path.resolve(__dirname, "../../packages/payroll-engine/src/index.ts"),
    },
  },
  test: { include: ["test/**/*.test.ts"], testTimeout: 30000 },
});
