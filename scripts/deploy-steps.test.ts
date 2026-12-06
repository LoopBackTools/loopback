import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { JWT_NEEDS_INBOX } from "../src/settings.ts";
import { deploy, FailedError } from "./deploy-steps.ts";
import type { Ran, RunOptions } from "./deploy-steps.ts";
import type { Json, JsonObject } from "./json.ts";
import { RELEASE_CHECK_TIMEOUT_MS } from "./release-check.ts";

/**
 * The deploy's steps, in the order it takes them, run against a stand-in for every command it would
 * spawn: the release check, `cf`'s reads of the account and `cf deploy`. Nothing here reaches an
 * account. Each case names what the deploy runs, and what it never gets to.
 */

const TOKENS = JSON.stringify({
	owner: {
		inbox: "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c",
		agents: "3c2d1e0f5a4b69788796a5b4c3d2e1f00f1e2d3c4b",
	},
});

const ACCOUNT = { CLOUDFLARE_ACCOUNT_ID: "abc123" };

/** A command the deploy ran: the program's file name and its arguments, with what it was given. */
interface Called {
	readonly command: string;
	readonly args: ReadonlyArray<string>;
	readonly options: RunOptions;
}

/** What the account holds, as `cf` prints it: an install of 0.8 with its tokens, or nothing. */
interface Account {
	readonly exists: boolean;
	readonly secrets: ReadonlyArray<string>;
	readonly plan?: string;
	/** Whether the Worker holds each person's store, `Person`: it does unless said. */
	readonly holdsPerson?: boolean;
	/** The plain-text settings its current version binds, beside `LOOPBACK_PLAN`. */
	readonly settings?: Readonly<Record<string, string>>;
}

const INSTALLED: Account = { exists: true, secrets: ["LOOPBACK_TOKENS"], plan: "paid" };

const ok = (value: Json): Ran => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });

/** A vitest json report of the release check's one test: how it ended, and why where it failed. */
const reportOf = (status: "passed" | "failed", ...failureMessages: Array<string>): JsonObject => ({
	numFailedTests: status === "failed" ? 1 : 0,
	testResults: [
		{
			name: "test/release.test.ts",
			assertionResults: [
				{
					fullName: "the release this Worker runs the install is the server's and the UI's release",
					status,
					failureMessages,
				},
			],
		},
	],
});

/** What vitest says of a test that ran out of time. */
const TIMED_OUT = `Error: Test timed out in ${RELEASE_CHECK_TIMEOUT_MS}ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".`;

/** What the check says of an install that differs from its pins. */
const DIFFERS = `AssertionError: expected [ '@loopbacktools/app/dist/index.js differs from its pin' ] to deeply equal []`;

/**
 * A stand-in for spawning: answers the release check with `release`, `cf`'s reads from `before`
 * until `cf deploy` has run and from `after` once it has, and records every call.
 */
const runner = (options: {
	readonly release?: number;
	/** The JSON report the release check writes, as vitest's json reporter writes one. */
	readonly report?: JsonObject;
	readonly before?: Account;
	readonly after?: Account;
	/** The ids of the accounts `cf accounts list` gives: the build token's, in a button's build. */
	readonly accounts?: ReadonlyArray<string>;
}) => {
	const calls: Array<Called> = [];
	let deployed = false;

	const run = (command: string, args: ReadonlyArray<string>, given: RunOptions = {}): Ran => {
		calls.push({ command: basename(command), args, options: given });

		if (basename(command) === "vitest") {
			const file = args.find((arg) => arg.startsWith("--outputFile.json="))?.split("=")[1];
			const status = options.release ?? 0;
			const report = options.report ?? (status === 0 ? reportOf("passed") : undefined);

			if (file !== undefined && report !== undefined) {
				writeFileSync(file, JSON.stringify(report));
			}

			return { status, stdout: "release check output", stderr: "" };
		}

		const account = (deployed ? options.after : undefined) ?? options.before ?? INSTALLED;
		const [first, second] = args;

		if (first === "accounts" && second === "list") {
			return ok((options.accounts ?? ["abc123"]).map((id) => ({ id, name: `Account ${id}` })));
		}

		if (first === "deploy") {
			if (!args.includes("--dry-run")) {
				deployed = true;
			}

			return { status: 0, stdout: "", stderr: "" };
		}

		if (first === "durable-objects") {
			return ok(
				args.includes("1") && account.exists
					? [
							{ id: "n1", name: "loopback_Space", class: "Space", script: "loopback" },
							...((account.holdsPerson ?? true)
								? [{ id: "n2", name: "loopback_Person", class: "Person", script: "loopback" }]
								: []),
						]
					: [],
			);
		}

		if (!account.exists) {
			return { status: 1, stdout: "", stderr: "[10007] does not exist" };
		}

		if (second === "secrets") {
			return ok(account.secrets.map((name) => ({ name })));
		}

		if (second === "deployments") {
			return ok({
				deployments: [
					{ created_on: "2026-11-15T00:00:00Z", versions: [{ version_id: "v1", percentage: 100 }] },
				],
			});
		}

		if (second === "versions") {
			return ok({
				bindings: [
					{ name: "FILES", type: "r2_bucket", bucket_name: "loopback-files" },
					...(account.plan === undefined
						? []
						: [{ name: "LOOPBACK_PLAN", type: "plain_text", text: account.plan }]),
					...Object.entries(account.settings ?? {}).map(([name, text]) => ({
						name,
						type: "plain_text",
						text,
					})),
				],
			});
		}

		throw new Error(`The deploy ran something unexpected: ${command} ${args.join(" ")}`);
	};

	return { run, calls };
};

/** Runs the deploy with these arguments and settings, keeping what it said. */
const deployWith = (
	argv: ReadonlyArray<string>,
	settings: Readonly<Record<string, string>>,
	run: ReturnType<typeof runner>["run"],
) => {
	const said: Array<string> = [];

	const result = (() => {
		try {
			deploy(argv, { ...ACCOUNT, ...settings }, run, (...parts) => said.push(parts.join(" ")));

			return undefined;
		} catch (error) {
			return error;
		}
	})();

	return { failed: result, said: said.join("\n") };
};

const secretsFile = (text: string) => {
	const file = join(mkdtempSync(join(tmpdir(), "loopback-deploy-")), "loopback.secrets");
	writeFileSync(file, text);

	return file;
};

const isDeploy = (call: Called) => call.command === "cf" && call.args[0] === "deploy";

describe("the deploy's arguments", () => {
	it("refuses one it doesn't know before it runs anything", () => {
		const { run, calls } = runner({});
		const { failed } = deployWith(["--dryrun"], {}, run);
		expect(failed).toBeInstanceOf(FailedError);
		expect(failed).toHaveProperty(
			"message",
			expect.stringMatching(/^Unknown argument "--dryrun"\.\nUsage: /),
		);
		expect(calls).toEqual([]);
	});

	it("refuses --mode cpu-check rather than redeploy the live Worker under its own name", () => {
		const { run, calls } = runner({});
		const { failed } = deployWith(["--mode", "cpu-check"], {}, run);
		expect(failed).toHaveProperty(
			"message",
			expect.stringMatching(/pnpm exec cf deploy --mode cpu-check/),
		);
		expect(calls).toEqual([]);
	});

	it("stops on a secrets file that isn't there, before it runs anything", () => {
		const { run, calls } = runner({});
		const { failed } = deployWith(["--secrets-file=/nowhere/loopback.secrets"], {}, run);
		expect(failed).toHaveProperty(
			"message",
			"There is no secrets file at /nowhere/loopback.secrets.",
		);
		expect(calls).toEqual([]);
	});

	it("uploads the secrets file given as --secrets-file=<file>, saying it uploads its tokens", () => {
		const file = secretsFile(`LOOPBACK_TOKENS=${TOKENS}\n`);
		const { run, calls } = runner({});
		const { failed, said } = deployWith([`--secrets-file=${file}`], {}, run);
		expect(failed).toBeUndefined();
		expect(said).toContain(`uploading tokens from ${file}.`);
		expect(calls.filter(isDeploy).map((call) => call.args)).toEqual([
			["deploy", "--no-provision", "--secrets-file", file],
		]);
	});
});

describe("the deploy's settings", () => {
	it("refuses the JWT settings without LOOPBACK_INBOX_URL before it runs anything", () => {
		const { run, calls } = runner({});

		const { failed } = deployWith(
			["--dry-run"],
			{
				LOOPBACK_JWKS_URL: "https://login.example.com/.well-known/jwks.json",
				LOOPBACK_JWT_ISSUER: "https://login.example.com",
				LOOPBACK_JWT_AUDIENCE: "https://loopback.example.com/mcp",
				LOOPBACK_SPACE_CLAIM: "org_id",
			},
			run,
		);

		expect(failed).toEqual(new FailedError(JWT_NEEDS_INBOX));
		expect(calls).toEqual([]);
	});
});

describe("the release check", () => {
	it("runs first, and an install that differs stops the deploy before the account is read", () => {
		const { run, calls } = runner({ release: 1, report: reportOf("failed", DIFFERS) });
		const { failed } = deployWith([], {}, run);
		expect(failed).toBeInstanceOf(FailedError);
		expect(failed).toHaveProperty(
			"message",
			expect.stringMatching(/isn't the release test\/release\.test\.ts pins/),
		);
		expect(failed).toHaveProperty("message", expect.stringContaining("differs from its pin"));
		expect(calls).toHaveLength(1);
		expect(calls[0]?.command).toBe("vitest");
	});

	it("gives the check the time it takes on a busy machine, whatever the test file says", () => {
		const { run, calls } = runner({});
		deployWith([], {}, run);
		expect(RELEASE_CHECK_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
		expect(calls[0]?.args).toEqual(
			expect.arrayContaining([
				"run",
				"--project",
				"node",
				`--testTimeout=${RELEASE_CHECK_TIMEOUT_MS}`,
				"test/release.test.ts",
			]),
		);
	});

	it("that ran out of time says so, and never that the install isn't the release", () => {
		const { run, calls } = runner({ release: 1, report: reportOf("failed", TIMED_OUT) });
		const { failed } = deployWith([], {}, run);
		expect(failed).toBeInstanceOf(FailedError);
		expect(failed).toHaveProperty("message", expect.stringMatching(/ran out of time/));
		expect(failed).toHaveProperty("message", expect.not.stringMatching(/isn't the release/));
		expect(failed).toHaveProperty("message", expect.not.stringMatching(/node_modules/));
		expect(calls).toHaveLength(1);
	});

	it("that couldn't run says so, with what it printed, and never that the install isn't the release", () => {
		const { run, calls } = runner({ release: 1 });
		const { failed } = deployWith([], {}, run);
		expect(failed).toBeInstanceOf(FailedError);
		expect(failed).toHaveProperty("message", expect.stringMatching(/couldn't run/));
		expect(failed).toHaveProperty("message", expect.stringContaining("release check output"));
		expect(failed).toHaveProperty("message", expect.not.stringMatching(/isn't the release/));
		expect(calls).toHaveLength(1);
	});

	it("passing, lets the deploy read the account and deploy", () => {
		const { run, calls } = runner({});
		const { failed } = deployWith([], {}, run);
		expect(failed).toBeUndefined();
		expect(calls[0]?.command).toBe("vitest");
		expect(calls.slice(1).every((call) => call.command === "cf")).toBe(true);
		expect(calls.filter(isDeploy)).toHaveLength(1);
	});
});

describe("a dry run", () => {
	it("builds with cf deploy --dry-run and the planned settings, and never deploys", () => {
		const { run, calls } = runner({});
		const { failed, said } = deployWith(["--dry-run"], { LOOPBACK_PLAN: "paid" }, run);
		expect(failed).toBeUndefined();
		const deploys = calls.filter(isDeploy);
		expect(deploys.map((call) => call.args)).toEqual([["deploy", "--no-provision", "--dry-run"]]);
		expect(deploys[0]?.options.env).toMatchObject({
			LOOPBACK_NAME: "loopback",
			LOOPBACK_FILES_BUCKET: "loopback-files",
			LOOPBACK_PLAN: "paid",
		});
		expect(said).toMatch(/Nothing the deploy sets changes from loopback's current version\./);
		expect(said).toMatch(/Dry run: nothing was deployed\./);
	});

	it("says it deploys for Workers Free unless LOOPBACK_PLAN is paid", () => {
		const { run } = runner({});
		const free = /Deploying Loopback for Workers Free \(LOOPBACK_PLAN is not set\)/;

		expect(deployWith(["--dry-run"], {}, run).said).toMatch(free);
		expect(deployWith(["--dry-run"], { LOOPBACK_PLAN: "paid" }, run).said).not.toMatch(
			/Workers Free/,
		);
	});

	it("for a fresh install with no tokens, builds all the same, and says the real deploy needs them", () => {
		const { run, calls } = runner({ before: { exists: false, secrets: [] } });
		const { failed, said } = deployWith(["--dry-run"], {}, run);

		expect(failed).toBeUndefined();
		expect(calls.find(isDeploy)?.args).toEqual(["deploy", "--dry-run"]);
		expect(calls.filter((call) => isDeploy(call) && !call.args.includes("--dry-run"))).toEqual([]);
		expect(said).toContain(
			"provisioning its bucket, with no tokens yet: the real deploy needs them",
		);
		expect(said).toMatch(/Dry run: nothing was deployed\./);
	});

	it("for a fresh install with no tokens, refuses the real deploy before anything is deployed", () => {
		const { run, calls } = runner({ before: { exists: false, secrets: [] } });
		const { failed } = deployWith([], {}, run);

		expect(failed).toBeInstanceOf(FailedError);
		expect(failed).toHaveProperty(
			"message",
			expect.stringContaining("pnpm run deploy --secrets-file"),
		);
		expect(calls.filter(isDeploy)).toEqual([]);
	});

	it("for a fresh install, builds with no bucket named, so the deploy provisions one", () => {
		const file = secretsFile(JSON.stringify({ LOOPBACK_TOKENS: TOKENS }));
		const { run, calls } = runner({ before: { exists: false, secrets: [] } });

		const { failed, said } = deployWith(
			["--dry-run", "--secrets-file", file],
			{ LOOPBACK_FILES_BUCKET: "someone-elses-bucket" },
			run,
		);

		expect(failed).toBeUndefined();
		const built = calls.find(isDeploy);
		expect(built?.args).toEqual(["deploy", "--secrets-file", file, "--dry-run"]);
		expect(built?.options.env).not.toHaveProperty("LOOPBACK_FILES_BUCKET");
		expect(said).toContain("provisioning its bucket, uploading tokens from");
		expect(said).toContain("loopback doesn't exist yet: there is no current version to compare.");
	});

	it("shows LOOPBACK_PLAN going from paid to free when it is left unset, and refuses nothing for it", () => {
		const { run } = runner({});
		const { failed, said } = deployWith(["--dry-run"], {}, run);
		expect(failed).toBeUndefined();
		expect(said).toMatch(
			/What changes from loopback's current version:\n- LOOPBACK_PLAN: "paid" → "free"/,
		);
	});

	it("shows the inbox's assets going when LOOPBACK_INBOX_URL is set", () => {
		const { run } = runner({});

		const { said } = deployWith(
			["--dry-run"],
			{ LOOPBACK_PLAN: "paid", LOOPBACK_INBOX_URL: "https://inbox.example" },
			run,
		);

		expect(said).toMatch(/- Assets: our inbox stops being served here/);
	});
});

describe("the check after a deploy", () => {
	it("stops when the Worker holds no Person after the deploy, where every person's asks go", () => {
		const { run } = runner({ after: { ...INSTALLED, holdsPerson: false } });
		const { failed } = deployWith([], { LOOPBACK_PLAN: "paid" }, run);
		expect(failed).toBeInstanceOf(FailedError);
		expect(failed).toHaveProperty(
			"message",
			expect.stringMatching(
				/^The deploy ran, but the Worker doesn't hold each person's store \(Person\)/,
			),
		);
	});

	it("stops when a deploy with no secrets file leaves the Worker without its tokens", () => {
		const { run } = runner({ after: { ...INSTALLED, secrets: [] } });
		const { failed } = deployWith([], { LOOPBACK_PLAN: "paid" }, run);
		expect(failed).toBeInstanceOf(FailedError);
		expect(failed).toHaveProperty(
			"message",
			expect.stringMatching(/^The deploy ran, but it has no LOOPBACK_TOKENS/),
		);
	});
});

/**
 * A deploy from the Deploy to Cloudflare button: Workers Builds runs `pnpm run deploy` in a copy of
 * the repository, with `WORKERS_CI` set and no secrets file, and the button sets `LOOPBACK_TOKENS` on
 * the Worker from its form.
 */
describe("a deploy from the Deploy to Cloudflare button", () => {
	const BUTTON = { WORKERS_CI: "1" };

	it("installs fresh with no tokens given, and leaves them to the button", () => {
		const { run, calls } = runner({
			before: { exists: false, secrets: [] },
			after: { ...INSTALLED, secrets: [] },
		});

		const { failed, said } = deployWith([], BUTTON, run);

		expect(failed).toBeUndefined();
		expect(calls.filter(isDeploy).map((call) => call.args)).toEqual([["deploy"]]);
		expect(said).toContain(
			"provisioning its bucket, with no tokens yet: the Deploy to Cloudflare button sets LOOPBACK_TOKENS from its form",
		);
		expect(said).toContain("has no tokens until the button sets them");
		expect(said).toMatch(/Deployed loopback\.$/);
	});

	it("keeps the tokens the button set before the build, and checks they are still there", () => {
		const { run, calls } = runner({
			before: { exists: true, secrets: ["LOOPBACK_TOKENS"] },
			after: { ...INSTALLED, secrets: [] },
		});

		const { failed } = deployWith([], { ...BUTTON, LOOPBACK_PLAN: "paid" }, run);

		expect(calls.filter(isDeploy)).toHaveLength(1);
		expect(failed).toHaveProperty(
			"message",
			expect.stringMatching(/^The deploy ran, but it has no LOOPBACK_TOKENS/),
		);
	});

	it("reads the account from the build's token when CLOUDFLARE_ACCOUNT_ID isn't set", () => {
		const { run, calls } = runner({
			before: { exists: false, secrets: [] },
			after: { ...INSTALLED, secrets: [] },
			accounts: ["def456"],
		});

		const { failed, said } = deployWith([], { ...BUTTON, CLOUDFLARE_ACCOUNT_ID: "" }, run);

		expect(failed).toBeUndefined();
		expect(said).toContain("deploy loopback to account def456,");
		expect(calls.find(isDeploy)?.options.env).toHaveProperty("CLOUDFLARE_ACCOUNT_ID", "def456");
	});

	it("refuses a build token that reaches more than one account, naming the build variable to set", () => {
		const { run, calls } = runner({ accounts: ["def456", "ghi789"] });
		const { failed } = deployWith([], { ...BUTTON, CLOUDFLARE_ACCOUNT_ID: "" }, run);

		expect(failed).toBeInstanceOf(FailedError);
		expect(failed).toHaveProperty(
			"message",
			expect.stringContaining("set CLOUDFLARE_ACCOUNT_ID as a build variable"),
		);
		expect(calls.filter(isDeploy)).toEqual([]);
	});

	it("outside the button's build, still refuses a fresh install with no tokens", () => {
		const { run, calls } = runner({ before: { exists: false, secrets: [] } });
		const { failed } = deployWith([], { WORKERS_CI: "0" }, run);

		expect(failed).toBeInstanceOf(FailedError);
		expect(calls.filter(isDeploy)).toEqual([]);
	});
});
