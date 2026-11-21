import { describe, expect, it } from "vitest";
import { planNotice } from "./plan.ts";

describe("the plan a deploy is for", () => {
	it("says nothing when LOOPBACK_PLAN says paid, however it is written", () => {
		for (const paid of ["paid", "Paid", " PAID "]) {
			expect(planNotice(paid)).toBeUndefined();
		}
	});

	it("says so when a deploy falls back to Free, so a Paid deployment isn't switched unseen", () => {
		expect(planNotice(undefined)).toMatch(/Workers Free/);
		expect(planNotice(undefined)).toMatch(/LOOPBACK_PLAN=paid/);
		expect(planNotice("free")).toMatch(/LOOPBACK_PLAN is "free"/);
	});

	it("names a value it doesn't know", () => {
		expect(planNotice("pro")).toMatch(/"pro"/);
	});
});
