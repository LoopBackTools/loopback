import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { launch } from "./chrome.ts";

/** The helper's profiles in the temp folder: one per Chrome it starts. */
const profiles = () => readdirSync(tmpdir()).filter((name) => name.startsWith("loopback-chrome-"));

const saved = process.env["CHROME_PATH"];

afterEach(() => {
	if (saved === undefined) {
		delete process.env["CHROME_PATH"];
	} else {
		process.env["CHROME_PATH"] = saved;
	}
});

describe("the headless Chrome the pages test opens", () => {
	it("refuses a CHROME_PATH that names nothing, before it makes a profile", async () => {
		process.env["CHROME_PATH"] = "/nowhere/chrome";
		const before = profiles();
		await expect(launch()).rejects.toThrow(
			/CHROME_PATH names \/nowhere\/chrome, which isn't there/,
		);
		expect(profiles()).toEqual(before);
	});
});
