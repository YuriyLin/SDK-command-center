import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { environment: "node", include: ["src/**/*.test.ts"], setupFiles: ["src/orqy/test-setup.ts"] },
});
