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
		holdsSpace: holders.has(name),
		coreHoldsSpace: holders.has(`${name}-core`),
		...(filesBucket === undefined ? {} : { filesBucket }),
		secrets: read.secrets.flatMap((secret) =>
			typeof secret["name"] === "string" ? [secret["name"]] : [],
		),
	};
};

/** Every record of a paged list, read page by page from 1 until a page is empty. */
export const allPages = (
	read: (page: number) => readonly Record<string, unknown>[],
): readonly Record<string, unknown>[] => {
	const all: Record<string, unknown>[] = [];
	for (let page = 1; ; page++) {
		const records = read(page);
		if (records.length === 0) return all;
		all.push(...records);
	}
};
