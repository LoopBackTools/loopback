import { readTokens } from "@loopbacktools/server/edge";
import {
	BOTH_GATES,
	JWT_REQUIRED,
	missingJwtSetting,
	NO_TOKENS,
	OLD_TOKEN,
} from "../src/settings.ts";

/**
 * What a deploy does, from what the account holds. Pure: `scripts/deploy.ts` observes, this decides.
 *
 * A deployment is one Worker, `<name>`, holding every space in its `Space` Durable Object namespace
 * and the images in the bucket it binds as `FILES`. Deploying is one `cf deploy`, which keeps that
 * bucket by naming it. An unreleased build ran two Workers, `<name>` in front of `<name>-core`; no
 * deploy moves the spaces back out of a core, so that shape is refused.
 */

/** What the account holds of a deployment, as `scripts/deploy.ts` reads it. */
export interface Observed {
	/** `<name>` exists: it has a deployment. */
	readonly exists: boolean;
	/** A `Space` namespace belongs to `<name>`: it exists and holds the spaces. */
	readonly holdsSpace: boolean;
	/** A `Space` namespace belongs to `<name>-core`: the unreleased two-Worker shape. */
	readonly coreHoldsSpace: boolean;
	/** The bucket `<name>`'s current version binds as `FILES`, if any. */
	readonly filesBucket?: string;
	/** The names of the secrets `<name>` has. */
	readonly secrets: readonly string[];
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
		if (given.tokens !== undefined) return refuse(BOTH_GATES);
		if (observed.secrets.includes("LOOPBACK_TOKENS")) {
			return refuse(
				`${BOTH_GATES} ${name} still has LOOPBACK_TOKENS: delete it with \`cf workers secrets delete LOOPBACK_TOKENS --worker ${name}\` to move it behind your login.`,
			);
		}
		const missing = JWT_REQUIRED.find((setting) => !set(setting));
		if (missing !== undefined) return refuse(missingJwtSetting(missing));
	} else if (given.tokens !== undefined) {
		const tokens = readTokens(given.tokens);
		if ("problem" in tokens) return refuse(tokens.problem);
	} else if (!observed.secrets.includes("LOOPBACK_TOKENS")) {
		return refuse(observed.secrets.includes("LOOPBACK_TOKEN") ? OLD_TOKEN : NO_TOKENS);
	}

	if (observed.coreHoldsSpace) {
		return refuse(
			`This install runs the unreleased two-Worker shape: move Space from ${name}-core into ${name} first (see docs).`,
		);
	}
	if (observed.exists && !observed.holdsSpace) {
		return refuse(
			`${name} exists but holds no Space namespace, which no deploy of one Worker leaves, and deploying would give it new spaces beside whatever it held. Stop, and report it with the output of \`cf durable-objects namespaces list\`.`,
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

/**
 * The bucket a version binds as `FILES`, if it binds one, from the version as
 * `cf workers versions get` prints it: its bindings at the top level.
 */
export const filesBucketOf = (version: Record<string, unknown> | undefined): string | undefined => {
	const bindings = Array.isArray(version?.["bindings"])
		? (version["bindings"] as readonly Record<string, unknown>[])
		: [];
	const files = bindings.find(
		(binding) => binding["name"] === "FILES" && binding["type"] === "r2_bucket",
	);
	return typeof files?.["bucket_name"] === "string" ? files["bucket_name"] : undefined;
};

/** The Workers that hold a `Space` namespace, from the account's Durable Object namespaces. */
export const spaceHolders = (namespaces: readonly Record<string, unknown>[]): ReadonlySet<string> =>
	new Set(
		namespaces.flatMap((namespace) =>
			namespace["class"] === "Space" && typeof namespace["script"] === "string"
				? [namespace["script"]]
				: [],
		),
	);

/** What `cf` printed, which `observedFrom` reads. */
export interface Read {
	/** Every Durable Object namespace in the account. */
	readonly namespaces: readonly Record<string, unknown>[];
	/** `<name>`'s current version, or `undefined` when the Worker doesn't exist. */
	readonly version: Record<string, unknown> | undefined;
	/** `<name>`'s secrets, as `cf workers secrets list` prints them. */
	readonly secrets: readonly Record<string, unknown>[];
}

/** What the account holds of the deployment named `name`, from what `cf` printed. */
export const observedFrom = (name: string, read: Read): Observed => {
	const holders = spaceHolders(read.namespaces);
	const filesBucket = filesBucketOf(read.version);
	return {
		exists: read.version !== undefined,
		holdsSpace: holders.has(name),
		coreHoldsSpace: holders.has(`${name}-core`),
		...(filesBucket === undefined ? {} : { filesBucket }),
		secrets: read.secrets.flatMap((secret) =>
			typeof secret["name"] === "string" ? [secret["name"]] : [],
		),
	};
};

/**
 * A read of the account that can't be trusted: `cf` printed something other than what was asked for,
 * as an envelope that changed would. Reading nothing where something is would plan the spaces away,
 * so the deploy stops instead.
 */
export class Unreadable extends Error {
	override readonly name = "Unreadable";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const arrayOf = (value: unknown, what: string): readonly Record<string, unknown>[] => {
	if (!Array.isArray(value) || !value.every(isRecord)) {
		throw new Unreadable(
			`${what} was not a list of records: ${JSON.stringify(value)?.slice(0, 200)}`,
		);
	}
	return value;
};

/** One page of the account's Durable Object namespaces, which must be a list. */
export const namespacesPage = (value: unknown): readonly Record<string, unknown>[] =>
	arrayOf(value, "`cf durable-objects namespaces list`");

/** The Worker's secrets, which must be a list. */
export const secretsOf = (value: unknown): readonly Record<string, unknown>[] =>
	arrayOf(value, "`cf workers secrets list`");

/**
 * The version the Worker's latest deployment sends all its traffic to, from the deployments result:
 * an object with a `deployments` list, the latest of which holds exactly one version at 100%. A
 * deployment split between versions has no one current version, so it is refused.
 */
export const latestVersionId = (value: unknown): string => {
	const what = "`cf workers deployments list`";
	if (!isRecord(value)) throw new Unreadable(`${what} was not an object with deployments`);
	const deployments = arrayOf(value["deployments"], `${what}'s deployments`);
	if (deployments.some((each) => typeof each["created_on"] !== "string")) {
		throw new Unreadable(
			`${what} gave a deployment with no created_on, so the latest can't be told`,
		);
	}
	const latest = deployments.toSorted((a, b) =>
		String(b["created_on"]).localeCompare(String(a["created_on"])),
	)[0];
	if (latest === undefined) throw new Unreadable(`${what} gave no deployment`);
	const versions = arrayOf(latest["versions"], `${what}'s latest deployment's versions`);
	const [only, ...others] = versions;
	if (
		others.length > 0 ||
		(only !== undefined && only["percentage"] !== undefined && only["percentage"] !== 100)
	) {
		throw new Unreadable(
			`The latest deployment is split between versions, so no one version is current: ${JSON.stringify(versions)}`,
		);
	}
	const id = only?.["version_id"];
	if (typeof id !== "string")
		throw new Unreadable(`${what}'s latest deployment gave no version_id`);
	return id;
};

/** A version as `cf workers versions get` prints it: an object with its `bindings` at the top level. */
export const versionOf = (value: unknown): Record<string, unknown> => {
	if (!isRecord(value) || !Array.isArray(value["bindings"])) {
		throw new Unreadable(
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
	read: (page: number) => readonly Record<string, unknown>[],
): readonly Record<string, unknown>[] => {
	const all: Record<string, unknown>[] = [];
	const seen = new Set<unknown>();
	for (let page = 1; ; page++) {
		const records = read(page);
		if (records.length === 0) return all;
		for (const record of records) {
			const id = record["id"];
			if (id !== undefined) {
				if (seen.has(id))
					throw new Unreadable(`Page ${page} repeats the record ${JSON.stringify(id)}.`);
				seen.add(id);
			}
		}
		all.push(...records);
	}
};

/** What is wrong with the account after the deploy, if anything: the Worker holds the spaces, and binds the bucket kept. */
export const checkDeployed = (after: Observed, kept: string | undefined): string | undefined => {
	if (!after.holdsSpace) return "the Worker doesn't hold the spaces";
	if (after.filesBucket === undefined) {
		return kept === undefined
			? "it binds no FILES bucket"
			: `it binds no FILES bucket, not ${kept}`;
	}
	if (kept !== undefined && after.filesBucket !== kept) {
		return `it binds ${after.filesBucket} as FILES, not ${kept}`;
	}
	return undefined;
};
