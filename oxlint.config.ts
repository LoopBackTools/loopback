import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
	...cloudflare,
	ignorePatterns: [
		...cloudflare.ignorePatterns,
		".wrangler",
		".cloudflare",
		".agent/**",
		".agents/**",
		".claude/**",
		".codex/**",
		".continue/**",
		".cursor/**",
		".gemini/**",
		".opencode/**",
		".pi/**",
		".roo/**",
		".windsurf/**",
		"tools/oxlint/anti-slop/**",
	],
	jsPlugins: [
		...cloudflare.jsPlugins,
		{ name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
		{ name: "anti-slop-effect", specifier: "./tools/oxlint/anti-slop/effect/index.ts" },
	],
	rules: {
		...cloudflare.rules,

		"oxc/no-accumulating-spread": "error",
		"anti-slop/no-array-filter-map": "error",
		"anti-slop/no-reduce-accumulator-copy": "error",
		"anti-slop/no-chained-type-assertions": "error",
		"anti-slop/no-conditional-empty-object-spread": "off", // migrating
		"anti-slop/no-known-value-widening": "off", // migrating
		"anti-slop/no-module-mocking": "error",
		"anti-slop/no-object-parameters": "off", // migrating
		"anti-slop/no-reflect-apply": "error",
		"anti-slop/no-reflect-get": "error",
		"anti-slop/no-runtime-typeof": "off", // migrating
		"anti-slop/no-shape-in-symbol-names": "error",
		"anti-slop/no-unknown-parameters": "off", // migrating
		"anti-slop/no-unknown-returns": "off", // migrating
		"anti-slop/no-unknown-type-aliases": "error",
		"anti-slop/no-unsafe-dictionary-type": "off", // migrating
		"anti-slop/no-widen-then-assert": "error",
		"anti-slop/require-readable-spacing": "off", // migrating
		"anti-slop/require-safety-comment-for-type-assertion": "off", // migrating

		"anti-slop-effect/no-manual-effect-error-tag": "error",
		"anti-slop-effect/no-manual-tag-comparison": "error",
		"anti-slop-effect/no-manual-tagged-construction": "error",
		"anti-slop-effect/no-service-constructor-imports": "error",
		"anti-slop-effect/prefer-effect-match": "error",

		"@nkzw/no-instanceof": "off", // migrating
		"no-console": "off", // migrating
		"no-promise-executor-return": "off", // migrating
		"quality/no-conditional-empty-object-spread": "off", // migrating
		"quality/no-known-value-widening": "off", // migrating
		"quality/no-object-parameters": "off", // migrating
		"quality/no-unknown-returns": "off", // migrating
		"quality/no-unsafe-dictionary-type": "off", // migrating
		"typescript/no-unnecessary-type-assertion": "off", // migrating
		"typescript/no-unsafe-argument": "off", // migrating
		"typescript/no-unsafe-return": "off", // migrating
		"typescript/no-unsafe-type-assertion": "off", // migrating
		"unicorn/consistent-function-scoping": "off", // migrating
		"unicorn/numeric-separators-style": "off", // migrating
		"unicorn/prefer-string-raw": "off", // migrating
		"unicorn/prefer-string-replace-all": "off", // migrating
	},
	overrides: [
		...cloudflare.overrides,
		{
			// cf takes the Worker's entry module as a namespace import with the cf-worker attribute, the
			// form its config documents: the loader stands the import in for the module's path.
			files: ["cloudflare.config.ts", "test/worker/cloudflare.config.ts"],
			rules: { "import-x/no-namespace": "off" },
		},
	],
});
