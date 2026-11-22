import { DEFAULT_SPACE } from "@loopbacktools/server/edge";

/**
 * Removing a person from a deployment behind tokens (scripts/remove-person.ts): once their entry is
 * gone from `LOOPBACK_TOKENS` and the Worker deployed again, the core's `removePerson` takes out
 * everything their agents raised, their shared asks among them, their place in every group and the
 * marks they made, and closes their sockets. Their replies on other people's asks stay. The script
 * reaches the Worker's own `Core` entrypoint, as a service binding does, and calls it once for the
 * one space the token gate opens: it opens no route on the edge, and reads no token map.
 */

/** Why the script stopped, in the words its person is told. */
export class RefusedError extends Error {
	override readonly name = "Refused";
}

export const USAGE =
	"Usage: pnpm remove-person <name> [--dev], with <name> as LOOPBACK_TOKENS named them. --dev reaches the Worker pnpm dev runs here, not the deployed one.";

/** The core's call the script makes. */
export interface Core {
	readonly removePerson: (space: string, person: string) => Promise<void>;
}

/** Whom to remove, and from which Worker: the deployment's, or the one `pnpm dev` runs here. */
export interface Removal {
	readonly person: string;
	/** The Worker's name: `LOOPBACK_NAME`, as the deploy names it, or `loopback`. */
	readonly worker: string;
	readonly dev: boolean;
}

/** Reaches the Worker's `Core` for a removal, hands it to `call`, and lets it go once `call` settles. */
export type Reach = <Result>(
	removal: Removal,
	call: (core: Core) => Promise<Result>,
) => Promise<Result>;

/** What the arguments and the environment ask for, or why the script stops before reaching anything. */
const removalOf = (
	argv: ReadonlyArray<string>,
	environment: Readonly<Record<string, string | undefined>>,
): Removal => {
	const dev = argv.includes("--dev");
	const names = argv.filter((argument) => argument !== "--dev");
	const [given, ...more] = names;
	const person = given ?? "";

	if (person.trim() === "" || person.startsWith("-") || more.length > 0) {
		throw new RefusedError(USAGE);
	}

	// The gate keeps a token's name as written, so a name with space round it is another person's.
	if (person !== person.trim()) {
		throw new RefusedError(
			"The name has surrounding space, and the gate keeps a name as written, so trimmed it would name someone else. This script does not remove a name written that way: take its key out of LOOPBACK_TOKENS and deploy again, which ends that person's tokens.",
		);
	}

	if ((environment["LOOPBACK_JWKS_URL"] ?? "") !== "") {
		throw new RefusedError(
			"LOOPBACK_JWKS_URL is set: behind a login, each tenant has a space of its own, which a person is removed from with the core's removePerson for that space (docs/hosting.md). This script removes a person from the one space the token gate opens.",
		);
	}

	if (!dev && (environment["CLOUDFLARE_ACCOUNT_ID"] ?? "") === "") {
		throw new RefusedError(
			"CLOUDFLARE_ACCOUNT_ID is not set. Set it to the account the deployment is on, as the deploy does, so the script reaches that account's Worker and no other.",
		);
	}

	return { person, worker: environment["LOOPBACK_NAME"] || "loopback", dev };
};

/**
 * Removes the person the arguments name from the deployment, through `reach`: once, for the token
 * gate's one space. Refuses before reaching anything when no one, or more than one, is named, the
 * deployment is behind a login, or a deployed Worker's account isn't set.
 */
export const removePerson = async (
	argv: ReadonlyArray<string>,
	environment: Readonly<Record<string, string | undefined>>,
	reach: Reach,
): Promise<Removal> => {
	const removal = removalOf(argv, environment);
	await reach(removal, (core) => core.removePerson(DEFAULT_SPACE, removal.person));

	return removal;
};
