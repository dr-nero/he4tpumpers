import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    env: { NODE_ENV: "test" },
    // Several in-memory PGlite (WASM) databases in parallel worker processes crash natively on Windows.
    fileParallelism: false,
  },
});
