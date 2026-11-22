import { describe, expect, it } from "vitest";
import worker from "./remove-person/worker.ts";
import { SECRET_HEADER } from "./remove-person/header.ts";

/**
 * The remover Worker, called through its own `fetch` as a process on this machine, or a page
 * scanning localhost ports, would reach it: only the script that started it, holding its per-run
 * secret, may make it call `removePerson`.
 */

const SECRET = "per-run-secret";

const standIn = () => {
	const calls: Array<ReadonlyArray<string>> = [];

	return {
		calls,
		env: {
			SECRET,
			CORE: {
				removePerson: async (space: string, person: string) => {
					calls.push([space, person]);
				},
			},
		},
	};
};

const post = (headers: Record<string, string>) =>
	new Request("http://127.0.0.1:5173/?space=default&person=bob", { method: "POST", headers });

describe("the remover Worker", () => {
	it("removes the person for a request carrying the run's secret", async () => {
		const { calls, env } = standIn();
		const answer = await worker.fetch(post({ [SECRET_HEADER]: SECRET }), env);
		expect(answer.status).toBe(204);
		expect(calls).toEqual([["default", "bob"]]);
	});

	it.each([
		["no secret", {}],
		["a wrong secret", { [SECRET_HEADER]: "guess" }],
		[
			"the secret and an Origin, as a page in a browser sends",
			{ [SECRET_HEADER]: SECRET, Origin: "https://evil.example" },
		],
		["an Origin alone", { Origin: "https://evil.example" }],
	])("calls no removePerson for a POST with %s", async (_, headers) => {
		const { calls, env } = standIn();
		const answer = await worker.fetch(post(headers), env);
		expect(answer.status).toBe(403);
		expect(calls).toEqual([]);
	});

	it("calls no removePerson when the Worker holds no secret, even for an empty header that matches it", async () => {
		const { calls, env } = standIn();
		const answer = await worker.fetch(post({ [SECRET_HEADER]: "" }), { ...env, SECRET: "" });
		expect(answer.status).toBe(403);
		expect(calls).toEqual([]);
	});
});
