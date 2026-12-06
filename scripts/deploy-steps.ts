/**
 * The deploy's steps (scripts/deploy.ts), in order, each command run through `run`: the tests hand
 * it a stand-in, so they see what the deploy runs, and what it never gets to, without an account.
 *
 * 1. Read the arguments, the secrets file and the settings, refusing anything it doesn't know and
 *    any settings no deploy could run with (scripts/deploy-plan.ts's `settingsRefusal`). In the
 *    Deploy to Cloudflare button's build (`WORKERS_CI=1`), the account is the build token's when
 *    `CLOUDFLARE_ACCOUNT_ID` isn't set.
 * 2. Check the install is the release `test/release.test.ts` pins (scripts/release-check.ts), before
 *    anything is read from the account, telling an install that differs from a check that ran out of
 *    time or never ran.
 * 3. Read the account through `cf`, plan (scripts/deploy-plan.ts), and print the plan and what it
 *    changes from the Worker's current version.
 * 4. Under `--dry-run`, build with `cf deploy --dry-run`, which lists the bindings, and stop.
 *    Otherwise `cf deploy`, then read the account again and check what it holds.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Predicate } from "effect";
import { inboxSetting, JWT_SETTINGS, planOf } from "../src/settings.ts";
import {
	allPages,
	changes,
	checkDeployed,
	latestVersionId,
	namespacesPage,
	observedFrom,
	parseArguments,
	planDeploy,
	planLine,
	secretsOf,
	settingsRefusal,
	versionOf,
} from "./deploy-plan.ts";
import type { Observed, TokenSource } from "./deploy-plan.ts";
import type { Json, JsonObject } from "./json.ts";
import { planNotice } from "./plan.ts";
import { RELEASE_CHECK_TIMEOUT_MS, releaseCheckArgs, releaseVerdict } from "./release-check.ts";

const root = resolve(import.meta.dirname, "..");
const CF = join(root, "node_modules/.bin/cf");
const VITEST = join(root, "node_modules/.bin/vitest");

/** Why the deploy stopped, in the words its person is told. */
export class FailedError extends Error {
	override readonly name = "Failed";
}

/** What a command gave: its exit status, and what it printed when its output was captured. */
export interface Ran {
	readonly status: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

export interface RunOptions {
	/** The command's environment; the deploy's own unless given. */
	readonly env?: Readonly<Record<string, string | undefined>>;
	/** Shows what the command prints as it runs, rather than capturing it. */
	readonly shown?: boolean;
}

/** The environment the deploy runs in: its settings, and its account. */
export type Environment = Readonly<Record<string, string | undefined>>;

/** Runs a command at the repository's root. */
export type Run = (command: string, args: ReadonlyArray<string>, options?: RunOptions) => Ran;

/** Prints a line of what the deploy found or does. */
export type Say = (...parts: Array<unknown>) => void;

/** A secrets file: where it is, and what it holds. */
interface SecretsFile {
	readonly file: string;
	readonly text: string;
}

/** The secrets file's text, from its path with a leading `~/` read as the home folder. */
const readSecrets = (given: string): SecretsFile => {
	const file = resolve(given.startsWith("~/") ? join(homedir(), given.slice(2)) : given);

	try {
		return { file, text: readFileSync(file, "utf8") };
	} catch (error) {
		throw new FailedError(
			// SAFETY: readFileSync throws Node's errors, which carry their code.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- readFileSync's error, read for its code; a check would change what a thrown non-object gives.
			(error as { code?: unknown }).code === "ENOENT"
				? `There is no secrets file at ${file}.`
				: `The secrets file ${file} can't be read: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
};

/**
 * Runs the release check (scripts/release-check.ts) and stops the deploy unless the install is the
 * release, saying which of the three it was: an install that differs, which a clean install
 * mends; a check that ran out of time, which says nothing of the install; or a check that never ran.
 */
const checkRelease = (run: Run, environment: Readonly<Record<string, string | undefined>>) => {
	const folder = mkdtempSync(join(tmpdir(), "loopback-release-"));
	const report = join(folder, "report.json");

	try {
		const ran = run(VITEST, releaseCheckArgs(report), { env: environment });

		const written = (() => {
			try {
				// oxlint-disable-next-line typescript/no-unsafe-assignment -- JSON.parse returns any, and vitest's json report is JSON, read by releaseVerdict.
				const parsed: Json = JSON.parse(readFileSync(report, "utf8"));

				return parsed;
			} catch {
				return undefined;
			}
		})();

		const verdict = releaseVerdict(ran.status, written);

		if (verdict.kind === "differs") {
			throw new FailedError(
				`The install isn't the release test/release.test.ts pins, so the deploy stops before it reads the account. Remove \`node_modules\` and run \`pnpm install --frozen-lockfile\` (moving to another release leaves the old one's directories in \`node_modules/.pnpm\`, which an install alone doesn't clear), then deploy again. The release check said:\n${verdict.said}`,
			);
		}

		if (verdict.kind === "timedOut") {
			throw new FailedError(
				`The release check ran out of time: it took more than ${String(RELEASE_CHECK_TIMEOUT_MS / 1000)} s to read the install, so the deploy stops before it reads the account. That says nothing about the install itself. Run the deploy again once the machine is less busy.`,
			);
		}

		if (verdict.kind === "didNotRun") {
			throw new FailedError(
				`The release check couldn't run, so the deploy stops before it reads the account. It said:\n${ran.stdout}${ran.stderr}`,
			);
		}
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
};

/**
 * The account to deploy to: `CLOUDFLARE_ACCOUNT_ID`, or in the Deploy to Cloudflare button's build,
 * which may not set it, the one account its build token reaches, from `cf accounts list`.
 */
const accountOf = (environment: Environment, run: Run): string | undefined => {
	const given = environment["CLOUDFLARE_ACCOUNT_ID"];

	if ((given !== undefined && given !== "") || environment["WORKERS_CI"] !== "1") {
		return given;
	}

	const ran = run(CF, ["accounts", "list"], { env: environment });

	const ids = (() => {
		try {
			// oxlint-disable-next-line typescript/no-unsafe-assignment -- JSON.parse returns any, and what cf prints is JSON, read below.
			const parsed: Json = JSON.parse(ran.stdout);

			const accounts =
				Predicate.isObjectOrArray(parsed) && "result" in parsed ? parsed.result : parsed;

			return Array.isArray(accounts)
				? accounts.flatMap((account) =>
						Predicate.isObjectOrArray(account) && "id" in account && Predicate.isString(account.id)
							? [account.id]
							: [],
					)
				: [];
		} catch {
			return [];
		}
	})();

	if (ran.status !== 0 || ids.length !== 1) {
		const found =
			ran.status === 0
				? `the build's token reaches ${String(ids.length)} accounts`
				: `\`cf accounts list\` failed:\n${ran.stdout}${ran.stderr}\n`;

		throw new FailedError(
			`CLOUDFLARE_ACCOUNT_ID is not set, and ${found}, so the deploy can't tell which account to change. In the Worker's settings, under Build, set CLOUDFLARE_ACCOUNT_ID as a build variable, then retry the build.`,
		);
	}

	return ids[0];
};

export const deploy = (
	argv: ReadonlyArray<string>,
	received: Environment,
	run: Run,
	// oxlint-disable-next-line no-console -- the deploy prints what it finds as console.log formats it, the account's objects included.
	say: Say = console.log,
): void => {
	// The account, read once, is the one every `cf` command after this changes.
	const environment = Object.fromEntries([
		...Object.entries(received),
		["CLOUDFLARE_ACCOUNT_ID", accountOf(received, run)],
	]);

	/** The Deploy to Cloudflare button's build, in Workers Builds. */
	const button = environment["WORKERS_CI"] === "1";

	/**
	 * Runs `cf` with these arguments and reads what it prints as JSON. A read about the Worker answers
	 * `undefined` when it doesn't exist; any other failure stops the deploy, since reading nothing where
	 * something is would plan the spaces away.
	 */
	const cf = (
		args: ReadonlyArray<string>,
		about: "account" | "worker" = "account",
	): Json | undefined => {
		const ran = run(CF, args, { env: environment });
		const said = `${ran.stdout}${ran.stderr}`;

		if (ran.status !== 0) {
			if (about === "worker" && /\b10007\b|does not exist|not found/i.test(said)) {
				return undefined;
			}

			throw new FailedError(`\`cf ${args.join(" ")}\` failed:\n${said}`);
		}

		try {
			// oxlint-disable-next-line typescript/no-unsafe-assignment -- JSON.parse returns any, and what cf prints is JSON, read below and by deploy-plan.ts.
			const parsed: Json = JSON.parse(ran.stdout);

			return Predicate.isObjectOrArray(parsed) && "result" in parsed ? parsed.result : parsed;
		} catch {
			throw new FailedError(`\`cf ${args.join(" ")}\` printed something other than JSON:\n${said}`);
		}
	};

	/**
	 * The Worker's current version, or `undefined` when the Worker doesn't exist. A Worker that does
	 * exist must give a deployment, a version and its bindings (scripts/deploy-plan.ts), or the read
	 * stops.
	 */
	const currentVersion = (worker: string): JsonObject | undefined => {
		const deployments = cf(["workers", "deployments", "list", "--worker", worker], "worker");

		if (deployments === undefined) {
			return undefined;
		}

		const versionId = latestVersionId(deployments);

		return versionOf(cf(["workers", "versions", "get", "--worker-id", worker, versionId]));
	};

	/** What the account holds of the deployment named `name`. */
	const observe = (name: string): Observed => {
		const secrets = cf(["workers", "secrets", "list", "--worker", name], "worker");

		return observedFrom(name, {
			namespaces: allPages((page) =>
				namespacesPage(
					cf([
						"durable-objects",
						"namespaces",
						"list",
						"--page",
						String(page),
						"--per-page",
						"100",
					]),
				),
			),
			version: currentVersion(name),
			secrets: secrets === undefined ? [] : secretsOf(secrets),
		});
	};

	/**
	 * `LOOPBACK_TOKENS` as the secrets file gives it, as `cf deploy` reads the file: JSON, or dotenv,
	 * where the process's own environment wins.
	 */
	const tokensIn = (
		secrets: SecretsFile | undefined,
	): { readonly tokens: string; readonly from: "file" | "environment" } | undefined => {
		const fromEnvironment = environment["LOOPBACK_TOKENS"];

		if (secrets === undefined) {
			return undefined;
		}

		if (fromEnvironment !== undefined) {
			return { tokens: fromEnvironment, from: "environment" };
		}

		const { text } = secrets;

		if (text.trimStart().startsWith("{")) {
			// SAFETY: a secrets file that starts with { is a JSON object for cf deploy.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the secrets file's JSON, read as an object; checking it would add a refusal.
			const value = (JSON.parse(text) as JsonObject)["LOOPBACK_TOKENS"];

			return Predicate.isString(value) ? { tokens: value, from: "file" } : undefined;
		}

		for (const line of text.split(/\r?\n/)) {
			const match = /^\s*(?:export\s+)?LOOPBACK_TOKENS\s*=\s*(.*?)\s*$/.exec(line);

			if (match?.[1] === undefined) {
				continue;
			}

			const value = match[1];
			const quoted = /^(["'])(.*)\1$/.exec(value);

			const tokens =
				quoted?.[2] === undefined
					? value
					: quoted[1] === '"'
						? quoted[2].replaceAll(String.raw`\"`, '"')
						: quoted[2];

			return { tokens, from: "file" };
		}

		return undefined;
	};

	const parsed = parseArguments(argv);

	if ("refused" in parsed) {
		throw new FailedError(parsed.refused);
	}

	const { dryRun } = parsed;
	const name = environment["LOOPBACK_NAME"] || "loopback";
	const account = environment["CLOUDFLARE_ACCOUNT_ID"];

	if (account === undefined || account === "") {
		throw new FailedError(
			"CLOUDFLARE_ACCOUNT_ID is not set. Set it to the account to deploy to, so the deploy reads and changes that account and no other.",
		);
	}

	const secrets = parsed.secretsFile === undefined ? undefined : readSecrets(parsed.secretsFile);
	const given = tokensIn(secrets);
	const tokens = given?.tokens;
	const { origin: inbox, problem } = inboxSetting(environment);

	if (problem !== undefined) {
		throw new FailedError(problem);
	}

	const jwt = Object.fromEntries(JWT_SETTINGS.map((setting) => [setting, environment[setting]]));

	const settings = { name, jwt, tokens, inbox, dryRun, button };
	// Settings no deploy could run with are refused before the account is read.
	const refused = settingsRefusal(settings);

	if (refused !== undefined) {
		throw new FailedError(refused);
	}

	checkRelease(run, environment);

	say("The install is the release test/release.test.ts pins.");

	// The plan is read at every deploy, so one that falls back to Free says so. The deploy says it,
	// not cloudflare.config.ts, which every `cf` command in the folder reads, removing one included.
	const notice = planNotice(environment["LOOPBACK_PLAN"]);

	if (notice !== undefined) {
		say(notice);
	}

	const observed = observe(name);
	say(`What the account holds of ${name}:`, observed);

	const behindLogin = (environment["LOOPBACK_JWKS_URL"] ?? "") !== "";
	const plan = planDeploy(observed, settings);

	if (plan.kind === "refuse") {
		throw new FailedError(plan.reason);
	}

	// A dry run planned without tokens anywhere (planDeploy) says the real deploy needs them.
	const unset = tokens === undefined && !observed.secrets.includes("LOOPBACK_TOKENS");

	const source: TokenSource = behindLogin
		? { from: "login" }
		: unset
			? { from: button ? "button" : "none" }
			: secrets === undefined
				? { from: "worker" }
				: given === undefined
					? { from: "worker", file: secrets.file }
					: { from: given.from, file: secrets.file };

	say(planLine(name, account, plan.filesBucket, source));

	// What `cf deploy` runs with: the plan's bucket, or none, so it provisions one.
	const { LOOPBACK_FILES_BUCKET: _, ...rest } = environment;
	const named = { ...rest, LOOPBACK_NAME: name };

	const env =
		plan.filesBucket === undefined ? named : { ...named, LOOPBACK_FILES_BUCKET: plan.filesBucket };

	// Upgrading, `cf` refuses rather than provisions a new bucket if the name never reaches the config.
	const args = plan.filesBucket === undefined ? ["deploy"] : ["deploy", "--no-provision"];

	if (secrets !== undefined) {
		args.push("--secrets-file", secrets.file);
	}

	if (dryRun) {
		const built = run(CF, [...args, "--dry-run"], { env, shown: true });

		if (built.status !== 0) {
			throw new FailedError(
				"Stopped: `cf deploy --dry-run` failed, so the build or its config is wrong.",
			);
		}
	}

	const deploying = { plan: planOf(environment["LOOPBACK_PLAN"]) };
	const linked = inbox === undefined ? deploying : { ...deploying, inbox };

	const changed = changes(
		observed,
		plan.filesBucket === undefined ? linked : { ...linked, filesBucket: plan.filesBucket },
	);

	if (!observed.exists) {
		say(`${name} doesn't exist yet: there is no current version to compare.`);
	} else if (changed.length === 0) {
		say(`Nothing the deploy sets changes from ${name}'s current version.`);
	} else {
		say(
			`What changes from ${name}'s current version:\n${changed.map((line) => `- ${line}`).join("\n")}`,
		);
	}

	if (dryRun) {
		say("Dry run: nothing was deployed.");

		return;
	}

	const done = run(CF, args, { env, shown: true });

	if (done.status !== 0) {
		throw new FailedError("Stopped: `cf deploy` failed. Run the deploy again.");
	}

	const after = observe(name);
	const gate = behindLogin ? "jwt" : source.from === "button" ? "button" : "tokens";
	const wrong = checkDeployed(after, plan.filesBucket, gate);
	say(
		`After the deploy, ${name} ${after.holdsSpace ? "holds" : "does not hold"} Space, ${after.holdsPerson ? "holds" : "does not hold"} Person, binds ${after.filesBucket ?? "no FILES bucket"}, and ${behindLogin ? "is behind its login" : after.secrets.includes("LOOPBACK_TOKENS") ? "has its tokens" : gate === "button" ? "has no tokens until the button sets them" : "has no tokens"}.`,
	);

	if (wrong !== undefined) {
		throw new FailedError(
			`The deploy ran, but ${wrong}: ${JSON.stringify(after)}. Stop, and report it.`,
		);
	}

	say(`Deployed ${name}.`);
};
