import { DEFAULT_SPACE } from "@loopbacktools/server/edge";
import { describe, expect, it } from "vitest";
import { removePerson, RefusedError, USAGE } from "./removal.ts";
import type { Core, Reach, Removal } from "./removal.ts";

/**
 * Removing a person from a deployment behind tokens, run against a stand-in for its core: the
 * script reaches the Worker's `Core` once, and calls `removePerson` once, for the one space the token
 * gate opens. Nothing here reaches an account or a Worker.
 */

const BO = {
	inbox: "b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0-inbox",
	agents: "b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0-agents",
};

/** The deploy's environment: an account, and tokens that still name Bo, which the script never reads. */
const ENVIRONMENT = {
	CLOUDFLARE_ACCOUNT_ID: "abc123",
	LOOPBACK_TOKENS: JSON.stringify({ bo: BO }),
};

/** A stand-in for reaching the core: records which Worker was reached, and every call made on it. */
const standIn = () => {
	const reached: Array<Removal> = [];
	const calls: Array<ReadonlyArray<string>> = [];

	const core: Core = {
		removePerson: async (space, person) => {
			calls.push([space, person]);
		},
	};

	const reach: Reach = async (removal, call) => {
		reached.push(removal);

		return call(core);
	};

	return { reached, calls, reach };
};

describe("removing a person", () => {
	it.each([[[]], [[""]], [["   "]], [["--dev"]]])(
		"refuses a missing or blank name, %j, before it reaches anything",
		async (argv: ReadonlyArray<string>) => {
			const { reached, reach } = standIn();
			await expect(removePerson(argv, ENVIRONMENT, reach)).rejects.toThrow(new RefusedError(USAGE));
			expect(reached).toEqual([]);
		},
	);

	it.each([[" bo"], ["bo "], ["\tbo"]])(
		"refuses %j, whose surrounding space the gate would keep in the id, rather than trim it to another person",
		async (name) => {
			const { reached, reach } = standIn();
			await expect(removePerson([name], ENVIRONMENT, reach)).rejects.toThrow(
				/surrounding space.*does not remove a name written that way: take its key out of LOOPBACK_TOKENS/,
			);
			expect(reached).toEqual([]);
		},
	);

	it("calls removePerson once, for the deployment's one space and the name given", async () => {
		const { reached, calls, reach } = standIn();
		await removePerson(["bo"], ENVIRONMENT, reach);
		expect(reached).toEqual([{ person: "bo", worker: "loopback", dev: false }]);
		expect(calls).toEqual([[DEFAULT_SPACE, "bo"]]);
	});

	it("reaches the Worker under the deployment's name, or the one pnpm dev runs here", async () => {
		const named = standIn();
		await removePerson(["bo"], { ...ENVIRONMENT, LOOPBACK_NAME: "rehearsal" }, named.reach);
		expect(named.reached).toEqual([{ person: "bo", worker: "rehearsal", dev: false }]);

		const dev = standIn();
		await removePerson(["bo", "--dev"], {}, dev.reach);
		expect(dev.reached).toEqual([{ person: "bo", worker: "loopback", dev: true }]);
		expect(dev.calls).toEqual([[DEFAULT_SPACE, "bo"]]);
	});

	it("refuses to reach a deployed Worker without the account the deploy names", async () => {
		const { reached, reach } = standIn();
		await expect(removePerson(["bo"], {}, reach)).rejects.toThrow(
			/CLOUDFLARE_ACCOUNT_ID is not set/,
		);
		expect(reached).toEqual([]);
	});

	it("refuses a deployment behind a login, whose spaces are its tenants'", async () => {
		const { reached, reach } = standIn();
		await expect(
			removePerson(
				["bo"],
				{ ...ENVIRONMENT, LOOPBACK_JWKS_URL: "https://login.example/jwks" },
				reach,
			),
		).rejects.toThrow(/LOOPBACK_JWKS_URL is set/);
		expect(reached).toEqual([]);
	});

	it("refuses an argument it doesn't know", async () => {
		const { reached, reach } = standIn();
		await expect(removePerson(["bo", "ada"], ENVIRONMENT, reach)).rejects.toThrow(
			new RefusedError(USAGE),
		);
		expect(reached).toEqual([]);
	});
});
