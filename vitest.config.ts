import { cloudflareTest } from "@cloudflare/vitest-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/** The test Worker: src/worker.ts with the token gate's settings (test/worker/cloudflare.config.ts). */
const testWorker = {
	experimental: { newConfig: { configPath: "./test/worker/cloudflare.config.ts" } },
};

export default defineConfig({
	test: {
		projects: [
			// The Worker runs in the Workers runtime, called through its own `fetch`.
			{
				plugins: [cloudflareTest(testWorker)],
				test: {
					name: "worker",
					include: ["test/worker/*.test.ts"],
					setupFiles: ["./test/worker/setup.ts"],
				},
			},
			// The same Worker deployed to serve the API alone, its inbox on another origin: the setting is
			// a binding the deploy adds, so this project adds it to the test Worker's.
			{
				plugins: [
					cloudflareTest({
						...testWorker,
						miniflare: { bindings: { LOOPBACK_INBOX_URL: "https://inbox.example" } },
					}),
				],
				test: {
					name: "api-alone",
					include: ["test/worker/api-alone/*.test.ts"],
					setupFiles: ["./test/worker/setup.ts"],
				},
			},
			// The inbox's own code runs in jsdom, without the Worker build the Vite config adds.
			{
				plugins: [react()],
				test: {
					name: "web",
					environment: "jsdom",
					include: ["test/web/**/*.test.{ts,tsx}"],
					setupFiles: ["./test/web/setup.ts"],
				},
			},
			// The deploy's scripts, the architecture's rules, the import reader they read through and the
			// release check read files and run commands, on Node.
			{
				test: {
					name: "node",
					environment: "node",
					include: ["scripts/**/*.test.ts", "test/*.test.ts", "tools/architecture/**/*.test.ts"],
				},
			},
		],
	},
});
