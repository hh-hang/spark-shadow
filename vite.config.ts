import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => ({
    root: "example",
    build: { outDir: "../docs", emptyOutDir: true },
    base: loadEnv(mode, __dirname, "VITE_").VITE_BASE_URL || "./",
}));
