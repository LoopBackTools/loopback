import { readTokens } from "@loopbacktools/server/edge";
import { BOTH_GATES, JWT_REQUIRED, missingJwtSetting, NO_TOKENS } from "../src/settings.ts";

/**
 * What a deploy does, from its arguments and what the account holds. Pure: `scripts/deploy-steps.ts`
 * observes, this decides.
 *
 * A deployment is one Worker, `<name>`, holding the workspace's store in its `Space` Durable Object
 * namespace, each person's in its `Person` namespace, and the images in the bucket it binds as
 * `FILES`. Deploying is one `cf deploy`, which keeps that bucket by naming it.
 */

/** What the account holds of a deployment, as `scripts/deploy-steps.ts` reads it. */
export interface Observed {
	/** `<name>` exists: it has a deployment. */
	readonly exists: boolean;
	/** A `Space` namespace belongs to `<name>`: it exists and holds the spaces. */
	readonly holdsSpace: boolean;
	/** A `Person` namespace belongs to `<name>`: it holds each person's store. */
	readonly holdsPerson: boolean;
	/** The bucket `<name>`'s current version binds as `FILES`, if any. */
	readonly filesBucket?: string;
	/** The names of the secrets `<name>` has. */
	readonly secrets: ReadonlyArray<string>;
	/**
	 * The settings `<name>`'s current version binds as plain text, each with its value, or `undefined`
	 * where `cf` printed none: `LOOPBACK_PLAN`, `LOOPBACK_INBOX_URL`, the JWT gate's.
	 */
	readonly settings: Readonly<Record<string, string | undefined>>;
}

/** What the person deploying gave. */
export interface Given {
	/** The deployment's name: its Worker. `loopback` unless said otherwise. */
	readonly name?: string;
	/** `LOOPBACK_TOKENS` from the secrets file, when it carries it. */
	readonly tokens?: string;
	/** The JWT gate's settings, from the environment the deploy runs in, for a Worker behind a login. */
	readonly jwt?: Readonly<Record<string, string | undefined>>;
}

/** The deploy to run, with the bucket to keep, or why it must not run, in the words its person is told. */
export type Plan =
	| { readonly kind: "deploy"; readonly filesBucket?: string }
	| { readonly kind: "refuse"; readonly reason: string };

const refuse = (reason: string): Plan => ({ kind: "refuse", reason });

/**
 * Whether to deploy, from what the account holds. Refuses before anything is deployed when the Worker
 * would come up with no tokens the gate accepts, or with both gates' settings, or when the account
 * holds what a deploy can't carry on from.
 */
export const planDeploy = (observed: Observed, given: Given): Plan => {
	const name = given.name ?? "loopback";
	const jwt = given.jwt ?? {};
	const set = (setting: string) => (jwt[setting] ?? "") !== "";

	if (set("LOOPBACK_JWKS_URL")) {
		if (given.tokens !== undefined) {
			return refuse(BOTH_GATES);
		}

		if (observed.secrets.includes("LOOPBACK_TOKENS")) {
			return refuse(
				`${BOTH_GATES} ${name} still has LOOPBACK_TOKENS: delete it with \`cf workers secrets delete LOOPBACK_TOKENS --worker ${name}\` to move it behind your login.`,
			);
		}

		const missing = JWT_REQUIRED.find((setting) => !set(setting));

		if (missing !== undefined) {
			return refuse(missingJwtSetting(missing));
		}
	} else if (given.tokens !== undefined) {
		const tokens = readTokens(given.tokens);

		if ("problem" in tokens) {
			return refuse(tokens.problem);
		}
	} else if (!observed.secrets.includes("LOOPBACK_TOKENS")) {
		return refuse(NO_TOKENS);
	}

	if (observed.exists && !observed.holdsSpace) {
		return refuse(
			`${name} exists but holds no Space namespace, which no deploy leaves, and deploying would give it new spaces beside whatever it held. Stop, and report it with the output of \`cf durable-objects namespaces list\`.`,
		);
	}

	if (observed.holdsSpace && observed.filesBucket === undefined) {
		return refuse(
			`${name} holds the spaces but binds no FILES bucket, so a deploy would leave their images behind. Stop, and report it.`,
		);
	}

	return observed.filesBucket === undefined
		? { kind: "deploy" }
		: { kind: "deploy", filesBucket: observed.filesBucket };
};

/** The bindings of a version as `cf workers versions get` prints it, or none. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
const bindingsOf = (version: Record<string, unknown> | undefined) => {
	const bindings = version?.["bindings"];

	if (!Array.isArray(bindings)) {
		return [];
	}

	// SAFETY: cf lists a version's bindings as records.
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	return bindings as ReadonlyArray<Record<string, unknown>>;
};

/**
 * The bucket a version binds as `FILES`, if it binds one, from the version as
 * `cf workers versions get` prints it: its bindings at the top level.
 */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
export const filesBucketOf = (version: Record<string, unknown> | undefined): string | undefined => {
	const bindings = bindingsOf(version);

	const files = bindings.find(
		(binding) => binding["name"] === "FILES" && binding["type"] === "r2_bucket",
	);

	// oxlint-disable-next-line anti-slop/no-runtime-typeof -- this check is the read of what cf prints; a schema in its place would refuse in other words.
	return typeof files?.["bucket_name"] === "string" ? files["bucket_name"] : undefined;
};

/**
 * The settings a version binds as plain text, from the version as `cf workers versions get` prints
 * it: each binding of type `plain_text`, with its `text` where it has one.
 */
export const settingsOf = (
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	version: Record<string, unknown> | undefined,
): Readonly<Record<string, string | undefined>> => {
	const bindings = bindingsOf(version);

	return Object.fromEntries(
		bindings.flatMap((binding) =>
			// oxlint-disable-next-line anti-slop/no-runtime-typeof -- this check is the read of what cf prints; a schema in its place would refuse in other words.
			binding["type"] === "plain_text" && typeof binding["name"] === "string"
				? // oxlint-disable-next-line anti-slop/no-runtime-typeof -- this check is the read of what cf prints; a schema in its place would refuse in other words.
					[[binding["name"], typeof binding["text"] === "string" ? binding["text"] : undefined]]
				: [],
		),
	);
};

/** The Workers that hold a namespace of `className`, from the account's Durable Object namespaces. */
export const holdersOf = (
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	namespaces: ReadonlyArray<Record<string, unknown>>,
	className: "Space" | "Person",
): ReadonlySet<string> =>
	new Set(
		namespaces.flatMap((namespace) =>
			// oxlint-disable-next-line anti-slop/no-runtime-typeof -- this check is the read of what cf prints; a schema in its place would refuse in other words.
			namespace["class"] === className && typeof namespace["script"] === "string"
				? [namespace["script"]]
				: [],
		),
	);

/** What `cf` printed, which `observedFrom` reads. */
export interface Read {
	/** Every Durable Object namespace in the account. */
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	readonly namespaces: ReadonlyArray<Record<string, unknown>>;
	/** `<name>`'s current version, or `undefined` when the Worker doesn't exist. */
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	readonly version: Record<string, unknown> | undefined;
	/** `<name>`'s secrets, as `cf workers secrets list` prints them. */
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	readonly secrets: ReadonlyArray<Record<string, unknown>>;
}

/** What the account holds of the deployment named `name`, from what `cf` printed. */
export const observedFrom = (name: string, read: Read): Observed => {
	const filesBucket = filesBucketOf(read.version);

	const held = {
		exists: read.version !== undefined,
		holdsSpace: holdersOf(read.namespaces, "Space").has(name),
		holdsPerson: holdersOf(read.namespaces, "Person").has(name),
	};

	const kept = {
		secrets: read.secrets.flatMap((secret) =>
			// oxlint-disable-next-line anti-slop/no-runtime-typeof -- this check is the read of what cf prints; a schema in its place would refuse in other words.
			typeof secret["name"] === "string" ? [secret["name"]] : [],
		),
		settings: settingsOf(read.version),
	};

	return filesBucket === undefined ? { ...held, ...kept } : { ...held, filesBucket, ...kept };
};

/**
 * A read of the account that can't be trusted: `cf` printed something other than what was asked for,
 * as an envelope that changed would. Reading nothing where something is would plan the spaces away,
 * so the deploy stops instead.
 */
export class UnreadableError extends Error {
	override readonly name = "Unreadable";
}

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
const isRecord = (value: unknown): value is Record<string, unknown> =>
	// oxlint-disable-next-line anti-slop/no-runtime-typeof -- this check is the read of what cf prints; a schema in its place would refuse in other words.
	typeof value === "object" && value !== null && !Array.isArray(value);

// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf printed, unknown until this reads it; a schema in its place would refuse in other words. And it is what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
const arrayOf = (value: unknown, what: string): ReadonlyArray<Record<string, unknown>> => {
	if (!Array.isArray(value) || !value.every(isRecord)) {
		throw new UnreadableError(
			`${what} was not a list of records: ${JSON.stringify(value)?.slice(0, 200)}`,
		);
	}

	return value;
};

/** One page of the account's Durable Object namespaces, which must be a list. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf printed, unknown until this reads it; a schema in its place would refuse in other words. And it is what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
export const namespacesPage = (value: unknown): ReadonlyArray<Record<string, unknown>> =>
	arrayOf(value, "`cf durable-objects namespaces list`");

/** The Worker's secrets, which must be a list. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf printed, unknown until this reads it; a schema in its place would refuse in other words. And it is what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
export const secretsOf = (value: unknown): ReadonlyArray<Record<string, unknown>> =>
	arrayOf(value, "`cf workers secrets list`");

/**
 * The version the Worker's latest deployment sends all its traffic to, from the deployments result:
 * an object with a `deployments` list, the latest of which holds exactly one version at 100%. A
 * deployment split between versions has no one current version, so it is refused.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- what cf printed, unknown until this reads it; a schema in its place would refuse in other words.
export const latestVersionId = (value: unknown): string => {
	const what = "`cf workers deployments list`";

	if (!isRecord(value)) {
		throw new UnreadableError(`${what} was not an object with deployments`);
	}

	const deployments = arrayOf(value["deployments"], `${what}'s deployments`);

	// oxlint-disable-next-line anti-slop/no-runtime-typeof -- this check is the read of what cf prints; a schema in its place would refuse in other words.
	if (deployments.some((each) => typeof each["created_on"] !== "string")) {
		throw new UnreadableError(
			`${what} gave a deployment with no created_on, so the latest can't be told`,
		);
	}

	const latest = deployments.toSorted((a, b) =>
		String(b["created_on"]).localeCompare(String(a["created_on"])),
	)[0];

	if (latest === undefined) {
		throw new UnreadableError(`${what} gave no deployment`);
	}

	const versions = arrayOf(latest["versions"], `${what}'s latest deployment's versions`);
	const [only, ...others] = versions;

	if (
		others.length > 0 ||
		(only !== undefined && only["percentage"] !== undefined && only["percentage"] !== 100)
	) {
		throw new UnreadableError(
			`The latest deployment is split between versions, so no one version is current: ${JSON.stringify(versions)}`,
		);
	}

	const id = only?.["version_id"];

	// oxlint-disable-next-line anti-slop/no-runtime-typeof -- this check is the read of what cf prints; a schema in its place would refuse in other words.
	if (typeof id !== "string") {
		throw new UnreadableError(`${what}'s latest deployment gave no version_id`);
	}

	return id;
};

/** A version as `cf workers versions get` prints it: an object with its `bindings` at the top level. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf printed, unknown until this reads it; a schema in its place would refuse in other words. And it is what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
export const versionOf = (value: unknown): Record<string, unknown> => {
	if (!isRecord(value) || !Array.isArray(value["bindings"])) {
		throw new UnreadableError(
			`\`cf workers versions get\` printed no bindings at its top level: ${JSON.stringify(value)?.slice(0, 200)}`,
		);
	}

	return value;
};

/**
 * Every record of a paged list, read page by page from 1 until a page is empty. A page that repeats
 * a record already read (by its `id`) is a list that would not end, and stops the read.
 */
export const allPages = (
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	read: (page: number) => ReadonlyArray<Record<string, unknown>>,
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
): ReadonlyArray<Record<string, unknown>> => {
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	const all: Array<Record<string, unknown>> = [];
	const seen = new Set<unknown>();

	for (let page = 1; ; page++) {
		const records = read(page);

		if (records.length === 0) {
			return all;
		}

		for (const record of records) {
			const id = record["id"];

			if (id !== undefined) {
				if (seen.has(id)) {
					throw new UnreadableError(`Page ${page} repeats the record ${JSON.stringify(id)}.`);
				}

				seen.add(id);
			}
		}

		all.push(...records);
	}
};

/**
 * What is wrong with the account after the deploy, if anything: the Worker holds the spaces and each
 * person's store, binds the bucket kept, and can still say who anyone is. Behind tokens it has
 * `LOOPBACK_TOKENS`, which a deploy with no secrets file keeps; behind a login it binds the JWT gate's
 * settings, and no tokens.
 */
export const checkDeployed = (
	after: Observed,
	kept: string | undefined,
	gate: "tokens" | "jwt",
): string | undefined => {
	if (!after.holdsSpace) {
		return "the Worker doesn't hold the spaces";
	}

	if (!after.holdsPerson) {
		return "the Worker doesn't hold each person's store (Person)";
	}

	if (after.filesBucket === undefined) {
		return kept === undefined
			? "it binds no FILES bucket"
			: `it binds no FILES bucket, not ${kept}`;
	}

	if (kept !== undefined && after.filesBucket !== kept) {
		return `it binds ${after.filesBucket} as FILES, not ${kept}`;
	}

	if (gate === "tokens") {
		return after.secrets.includes("LOOPBACK_TOKENS")
			? undefined
			: "it has no LOOPBACK_TOKENS, so no token signs in";
	}

	const missing = JWT_REQUIRED.find((setting) => !(setting in after.settings));

	if (missing !== undefined) {
		return `it binds no ${missing}, which its JWT gate needs`;
	}

	if (after.secrets.includes("LOOPBACK_TOKENS")) {
		return "it still has LOOPBACK_TOKENS beside the JWT gate's settings";
	}

	return undefined;
};

/** What the deploy was asked to do, from its command line. */
export interface Arguments {
	readonly dryRun: boolean;
	/** The secrets file, as given: `cf deploy` uploads it with the version. */
	readonly secretsFile?: string;
}

export const USAGE = "Usage: pnpm run deploy [--dry-run] [--secrets-file <file>]";

/** A refusal of the deploy's arguments: the problem, then the usage. */
const refused = (problem: string) => ({ refused: `${problem}\n${USAGE}` });

/**
 * The deploy's arguments: `--dry-run`, and one secrets file, as `--secrets-file <file>` or
 * `--secrets-file=<file>`. Anything else is refused with the usage, since a deploy that read past
 * what it didn't know would run for real: a mistyped `--dry-run`, or `--mode cpu-check`, which is
 * `cf`'s and would deploy this Worker under its own name.
 */
export const parseArguments = (
	argv: ReadonlyArray<string>,
): Arguments | { readonly refused: string } => {
	let dryRun = false;
	let secretsFile: string | undefined;

	for (let at = 0; at < argv.length; at++) {
		const argument = argv[at] ?? "";

		if (argument === "--dry-run") {
			dryRun = true;
			continue;
		}

		if (argument === "--secrets-file" || argument.startsWith("--secrets-file=")) {
			const file =
				argument === "--secrets-file" ? argv[++at] : argument.slice("--secrets-file=".length);

			if (file === undefined || file === "" || file.startsWith("--")) {
				return refused("--secrets-file needs a file.");
			}

			if (secretsFile !== undefined) {
				return refused("--secrets-file is given twice.");
			}

			secretsFile = file;
			continue;
		}

		return refused(
			argument === "--mode" || argument.startsWith("--mode=")
				? `Unknown argument "${argument}". The CPU check's copy is deployed with \`pnpm exec cf deploy --mode cpu-check\` (README, "Free or Paid").`
				: `Unknown argument "${argument}".`,
		);
	}

	return secretsFile === undefined ? { dryRun } : { dryRun, secretsFile };
};

/**
 * Where the Worker's tokens come from on this deploy: the secrets file, the environment's
 * `LOOPBACK_TOKENS` over the file's, the Worker's own (kept, as a deploy with no tokens keeps them),
 * or none, behind a login.
 */
export type TokenSource =
	| { readonly from: "file" | "environment"; readonly file: string }
	| { readonly from: "worker"; readonly file?: string }
	| { readonly from: "login" };

/** The plan, as the deploy prints it before it does anything: the bucket, and the tokens. */
export const planLine = (
	name: string,
	account: string,
	filesBucket: string | undefined,
	tokens: TokenSource,
): string => {
	const bucket =
		filesBucket === undefined ? "provisioning its bucket" : `keeping the bucket ${filesBucket}`;

	const from =
		tokens.from === "file"
			? `uploading tokens from ${tokens.file}`
			: tokens.from === "environment"
				? `uploading tokens from LOOPBACK_TOKENS in the environment, over ${tokens.file}'s`
				: tokens.from === "login"
					? "behind the login LOOPBACK_JWKS_URL names, with no tokens"
					: tokens.file === undefined
						? "keeping the Worker's tokens"
						: `keeping the Worker's tokens, as ${tokens.file} holds no LOOPBACK_TOKENS`;

	return `The plan: deploy ${name} to account ${account}, ${bucket}, ${from}.`;
};

/** What the deploy will bind, which `changes` compares with the current version. */
export interface Planned {
	/** `LOOPBACK_PLAN`, as cloudflare.config.ts binds it. */
	readonly plan: string;
	/** The inbox's origin when the Worker serves the API alone; unset, it serves our inbox as assets. */
	readonly inbox?: string;
	/** The bucket kept as `FILES`; unset, the deploy provisions one. */
	readonly filesBucket?: string;
}

/**
 * What the deploy changes from the Worker's current version, a line each: `LOOPBACK_PLAN`, the
 * inbox's assets, and `FILES`. Nothing for a Worker that doesn't exist yet, since there is nothing to
 * compare. It refuses nothing: it says what will change, so a deploy left without `LOOPBACK_PLAN=paid`
 * or with a `LOOPBACK_INBOX_URL` it shouldn't have is seen before it runs.
 *
 * Whether the current version serves the inbox as assets is read from its `LOOPBACK_INBOX_URL`: the
 * config binds it exactly when the Worker has no assets, so the version's own assets aren't read.
 */
export const changes = (before: Observed, planned: Planned): ReadonlyArray<string> => {
	if (!before.exists) {
		return [];
	}

	const lines: Array<string> = [];
	const plan = before.settings["LOOPBACK_PLAN"];

	if (!("LOOPBACK_PLAN" in before.settings)) {
		lines.push(`LOOPBACK_PLAN: unset → "${planned.plan}"`);
	} else if (plan === undefined) {
		lines.push(`LOOPBACK_PLAN: → "${planned.plan}" (the current version's value wasn't printed)`);
	} else if (plan !== planned.plan) {
		lines.push(`LOOPBACK_PLAN: "${plan}" → "${planned.plan}"`);
	}

	const apiAlone = "LOOPBACK_INBOX_URL" in before.settings;
	const inbox = before.settings["LOOPBACK_INBOX_URL"];

	if (!apiAlone && planned.inbox !== undefined) {
		lines.push(
			`Assets: our inbox stops being served here; the Worker serves the API alone, linking to ${planned.inbox}`,
		);
	} else if (apiAlone && planned.inbox === undefined) {
		lines.push(
			`Assets: our inbox is served here again, where the Worker served the API alone, linking to ${inbox ?? "an origin cf didn't print"}`,
		);
	} else if (apiAlone && inbox !== planned.inbox) {
		lines.push(
			inbox === undefined
				? `LOOPBACK_INBOX_URL: → "${planned.inbox}" (the current version's value wasn't printed)`
				: `LOOPBACK_INBOX_URL: "${inbox}" → "${planned.inbox}"`,
		);
	}

	if (planned.filesBucket === undefined) {
		lines.push(`FILES: ${before.filesBucket ?? "none"} → a new bucket, provisioned by the deploy`);
	} else if (before.filesBucket !== planned.filesBucket) {
		lines.push(`FILES: ${before.filesBucket ?? "none"} → ${planned.filesBucket}`);
	}

	return lines;
};
