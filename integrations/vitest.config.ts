import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["google-sheets/test/**/*.test.ts", "jira/test/**/*.test.ts", "teams/test/**/*.test.ts", "kubernetes/test/**/*.test.ts"],
  },
});
