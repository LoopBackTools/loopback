import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { deploy, Failed, type Ran, type RunOptions } from "./deploy-steps.ts";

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
	readonly args: readonly string[];
	readonly options: RunOptions;
}

/** What the account holds, as `cf` prints it: an install of 0.8 with its tokens, or nothing. */
interface Account {
	readonly exists: boolean;
	readonly secrets: readonly string[];
	readonly plan?: string;
	/**
	 * Whether the Worker holds each person's store, `Person`: unless said, not before the deploy, as
	 * an install from before revision 4 doesn't, and from the deploy on, which adds it.
	 */
	readonly holdsPerson?: boolean;
	/** The plain-text settings its current version binds, beside `LOOPBACK_PLAN`. */
	readonly settings?: Readonly<Record<string, string>>;
}

const INSTALLED: Account = { exists: true, secrets: ["LOOPBACK_TOKENS"], plan: "paid" };

const ok = (value: unknown): Ran => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });

/**
 * A stand-in for spawning: answers the release check with `release`, `cf`'s reads from `before`
 * until `cf deploy` has run and from `after` once it has, and records every call.
 */
const runner = (options: {
	readonly release?: number;
	readonly before?: Account;
	readonly after?: Account;
}) => {
	const calls: Called[] = [];
	let deployed = false;
	const run = (command: string, args: readonly string[], given: RunOptions = {}): Ran => {
		calls.push({ command: basename(command), args, options: given });
		if (basename(command) === "vitest") {
			return { status: options.release ?? 0, stdout: "release check output", stderr: "" };
		}
		const account = (deployed ? options.after : undefined) ?? options.before ?? INSTALLED;
		const [first, second] = args;
		if (first === "deploy") {
			if (!args.includes("--dry-run")) deployed = true;
			return { status: 0, stdout: "", stderr: "" };
		}
		if (first === "durable-objects") {
			return ok(
				args.includes("1") && account.exists
					? [
							{ id: "n1", name: "loopback_Space", class: "Space", script: "loopback" },
							...((account.holdsPerson ?? deployed)
								? [{ id: "n2", name: "loopback_Person", class: "Person", script: "loopback" }]
								: []),
						]
					: [],
			);
		}
		if (!account.exists) return { status: 1, stdout: "", stderr: "[10007] does not exist" };
		if (second === "secrets") return ok(account.secrets.map((name) => ({ name })));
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
	argv: readonly string[],
	settings: Readonly<Record<string, string>>,
	run: ReturnType<typeof runner>["run"],
) => {
	const said: string[] = [];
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
		expect(failed).toBeInstanceOf(Failed);
		expect((failed as Failed).message).toMatch(/^Unknown argument "--dryrun"\.\nUsage: /);
		expect(calls).toEqual([]);
	});

	it("refuses --mode cpu-check rather than redeploy the live Worker under its own name", () => {
		const { run, calls } = runner({});
		const { failed } = deployWith(["--mode", "cpu-check"], {}, run);
		expect((failed as Failed).message).toMatch(/pnpm exec cf deploy --mode cpu-check/);
		expect(calls).toEqual([]);
	});

	it("stops on a secrets file that isn't there, before it runs anything", () => {
		const { run, calls } = runner({});
		const { failed } = deployWith(["--secrets-file=/nowhere/loopback.secrets"], {}, run);
		expect((failed as Failed).message).toBe(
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

describe("the release check", () => {
	it("runs first, and a failing one stops the deploy before the account is read", () => {
		const { run, calls } = runner({ release: 1 });
		const { failed } = deployWith([], {}, run);
		expect(failed).toBeInstanceOf(Failed);
		expect((failed as Failed).message).toMatch(/isn't the release vendor\/SOURCE pins/);
		expect((failed as Failed).message).toContain("release check output");
		expect(calls.map((call) => [call.command, ...call.args])).toEqual([
			["vitest", "run", "--project", "node", "test/release.test.ts"],
		]);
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

describe("a deploy behind a login", () => {
	const LOGIN = {
		LOOPBACK_JWKS_URL: "https://login.example.com/.well-known/jwks.json",
		LOOPBACK_JWT_ISSUER: "https://login.example.com",
		LOOPBACK_JWT_AUDIENCE: "https://loopback.example.com/mcp",
		LOOPBACK_SPACE_CLAIM: "org_id",
	};
	/** An install behind the login, from before revision 4 unless it holds each person's store. */
	const behind = (holdsPerson: boolean): Account => ({
		exists: true,
		secrets: [],
		plan: "paid",
		holdsPerson,
		settings: LOGIN,
	});

	it("warns, before it builds, that nobody can answer until the login puts the kind claim on the inbox's token", () => {
		const { run } = runner({ before: behind(false) });
		const { failed, said } = deployWith(["--dry-run"], { LOOPBACK_PLAN: "paid", ...LOGIN }, run);
		expect(failed).toBeUndefined();
		expect(said).toContain(
			'Warning: Behind a login, only a token whose "kind" claim is "person" can answer an ask',
		);
		expect(said.indexOf("Warning:")).toBeLessThan(said.indexOf("Dry run: nothing was deployed."));
	});

	it("says nothing of it on a deploy again behind the same login", () => {
		const { run } = runner({ before: behind(true) });
		const { failed, said } = deployWith([], { LOOPBACK_PLAN: "paid", ...LOGIN }, run);
		expect(failed).toBeUndefined();
		expect(said).not.toContain("Warning:");
		expect(said).toContain("Deployed loopback.");
	});
});

describe("the check after a deploy", () => {
	it("stops when the Worker holds no Person after the deploy, where every person's asks go", () => {
		const { run } = runner({ after: { ...INSTALLED, holdsPerson: false } });
		const { failed } = deployWith([], { LOOPBACK_PLAN: "paid" }, run);
		expect(failed).toBeInstanceOf(Failed);
		expect((failed as Failed).message).toMatch(
			/^The deploy ran, but the Worker doesn't hold each person's store \(Person\)/,
		);
	});

	it("stops when a deploy with no secrets file leaves the Worker without its tokens", () => {
		const { run } = runner({ after: { ...INSTALLED, secrets: [] } });
		const { failed } = deployWith([], { LOOPBACK_PLAN: "paid" }, run);
		expect(failed).toBeInstanceOf(Failed);
		expect((failed as Failed).message).toMatch(/^The deploy ran, but it has no LOOPBACK_TOKENS/);
	});
});
