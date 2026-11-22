import { describe, expect, it } from "vitest";
import { planOf } from "../src/settings.ts";
import { deployedPlan, planNotice } from "./plan.ts";

describe("the plan a deploy is for", () => {
	it("is the plan the Worker reads from the same LOOPBACK_PLAN, whatever it says", () => {
		for (const value of [undefined, "", " ", "paid", "Paid", " PAID ", "free", "Free", "pro"]) {
			expect(deployedPlan(value), JSON.stringify(value)).toBe(planOf(value));
		}
	});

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
