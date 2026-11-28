import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    env: { NODE_ENV: "test", UPLOAD_DIR: path.join(os.tmpdir(), "he4t-test-uploads") },
    // Several in-memory PGlite (WASM) databases in parallel worker processes crash natively on Windows.
    fileParallelism: false,
  },
});
