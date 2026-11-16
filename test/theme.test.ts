import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("the app's theme", () => {
	it("is dark from the first paint, whatever the system prefers", async () => {
		const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
		expect(html).toMatch(/<html[^>]* data-mode="dark"/);
		expect(html).toContain('<meta name="color-scheme" content="dark" />');
	});
});
