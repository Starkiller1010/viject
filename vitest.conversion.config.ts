import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["tests/vite-conversion-test.ts"],
		testTimeout: 600_000,
	},
});
