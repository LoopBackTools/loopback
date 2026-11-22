import { readFile } from "node:fs/promises";
import { checkHead } from "@loopbacktools/app/shell";
import { describe, expect, it } from "vitest";

describe("the page the app is drawn in", () => {
	it("has the head the app needs: a viewport that reaches under a phone's bars, and dark from the first paint", async () => {
		const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
		expect(checkHead(html)).toEqual([]);
	});
});
