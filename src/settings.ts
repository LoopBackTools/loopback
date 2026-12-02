import {
	APP_INBOX,
	inboxAt,
	inboxOriginOf,
	jwtGate,
	NO_PEOPLE,
	NotConfigured,
	tokensGate,
	tokensPeople,
} from "@loopbacktools/server/edge";
import type { Gate, Inbox, People, WorkersPlan } from "@loopbacktools/server/edge";
import { Effect } from "effect";

/**
 * This Worker's settings, which are its composition's choices: who may use it, and where its inbox
 * is. Read by the Worker from its environment, and by the deploy before it deploys anything, so both
 * refuse with the same words, which name a setting and never a token.
 */
export interface Settings {
	/**
	 * Who may use this Loopback: a JSON object from each person's id to their two tokens, `{ "inbox":
	 * "<token>", "agents": "<token>" }`. Their inbox's answers their asks; their agents' only asks.
	 */
	readonly LOOPBACK_TOKENS?: string;
	/** The JWT gate's settings, for a space per tenant behind a login of the deployment's own. */
	readonly LOOPBACK_JWKS_URL?: string;
	readonly LOOPBACK_JWT_ISSUER?: string;
	/** The audiences a token may be for, between commas. */
	readonly LOOPBACK_JWT_AUDIENCE?: string;
	readonly LOOPBACK_SPACE_CLAIM?: string;
	readonly LOOPBACK_NAME_CLAIM?: string;
	/**
	 * The claim that says whose a token is: `person` on the person's own, which their inbox signs in
	 * with, and any other value, or none, on one of their agents'. `kind` unless set.
	 */
	readonly LOOPBACK_KIND_CLAIM?: string;
	/**
	 * The most seconds a token may live, from its `iat` to its `exp`, when the login issues no longer
	 * one: set, a token without an `iat`, one issued to live longer, and one issued further ahead of
	 * the clock than this, are refused. Unset, the login's own lifetimes, through `exp`, are the only
	 * bound.
	 */
	readonly LOOPBACK_TOKEN_MAX_SECONDS?: string;
	/**
	 * The most seconds since a person last signed in (the token's `auth_time`) that still lets them
	 * delete a group, change its members, or change who may decide an ask. Set, a token without an
	 * `auth_time`, or with an older one, is refused those with 403 `auth.reauthenticate`, and reads and
	 * answers as before. Unset, no sign-in is too old.
	 */
	readonly LOOPBACK_AUTH_MAX_AGE_SECONDS?: string;
	/**
	 * The origin the inbox is served from, when it isn't this Worker: set, the Worker serves the API
	 * alone, and links to the inbox's `/w/<space>` paths there.
	 */
	readonly LOOPBACK_INBOX_URL?: string;
}

/** What a deployment with no tokens is told. */
export const NO_TOKENS =
	'LOOPBACK_TOKENS is not set. Deploy with it in a secrets file (`pnpm run deploy --secrets-file <file>`), as {"owner": {"inbox": "<token>", "agents": "<token>"}} with each token from `openssl rand -hex 32`, or set LOOPBACK_JWKS_URL and the other JWT settings for a space per tenant.';

/** What a deployment with both gates' settings is told. */
export const BOTH_GATES =
	"Both LOOPBACK_TOKENS and LOOPBACK_JWKS_URL are set. Set one: tokens for a single space, or the JWT settings for a space per tenant.";

/** The settings a JWT-gated deployment can't do without, beside `LOOPBACK_JWKS_URL`. */
export const JWT_REQUIRED = [
	"LOOPBACK_JWKS_URL",
	"LOOPBACK_JWT_ISSUER",
	"LOOPBACK_JWT_AUDIENCE",
	"LOOPBACK_SPACE_CLAIM",
] as const;

/** What a JWT-gated deployment missing one of them is told. */
export const missingJwtSetting = (name: string) =>
	`${name} is not set; a JWT-gated deployment needs it.`;

/**
 * What a JWT-gated deployment with no inbox of its own is told: the inbox this Worker serves signs
 * in with a pasted token, so behind a login the Worker serves the API alone.
 */
export const JWT_NEEDS_INBOX =
	"LOOPBACK_INBOX_URL is not set; a JWT-gated deployment needs it. The inbox this Worker serves signs in with a pasted token, so behind a login the Worker serves the API alone, and links to your own inbox at the origin LOOPBACK_INBOX_URL names (docs/hosting.md).";

/**
 * Every JWT setting, the optional claims' among them: what the deploy reads from its environment and
 * the config binds (cloudflare.config.ts keeps its own list, which test/config.test.ts holds to this).
 */
export const JWT_SETTINGS = [
	...JWT_REQUIRED,
	"LOOPBACK_NAME_CLAIM",
	"LOOPBACK_KIND_CLAIM",
	"LOOPBACK_TOKEN_MAX_SECONDS",
	"LOOPBACK_AUTH_MAX_AGE_SECONDS",
] as const satisfies ReadonlyArray<keyof Settings>;

/**
 * The Workers plan `LOOPBACK_PLAN` names: Paid when it says `paid`, written any way, and Free
 * otherwise, unset included. The Worker sets its budgets by it, and the deploy says which it deploys.
 */
export const planOf = (setting: string | undefined): WorkersPlan =>
	setting?.trim().toLowerCase() === "paid" ? "paid" : "free";

/** A setting's value, or `undefined` when it is not set or set to nothing. */
const valueOf = (value: string | undefined) => (value === "" ? undefined : value);

/** What a deployment whose `LOOPBACK_TOKEN_MAX_SECONDS` is no positive number is told. */
export const TOKEN_MAX_SECONDS_REFUSED =
	"LOOPBACK_TOKEN_MAX_SECONDS must be a positive number of seconds, or unset.";

/** What a deployment whose `LOOPBACK_AUTH_MAX_AGE_SECONDS` is no positive number is told. */
export const AUTH_MAX_AGE_SECONDS_REFUSED =
	"LOOPBACK_AUTH_MAX_AGE_SECONDS must be a positive number of seconds, or unset.";

/** A seconds setting, read: the number it sets, or why it can't be read. */
interface SecondsSetting {
	readonly seconds?: number;
	readonly problem?: string;
}

/**
 * A seconds setting as the gate reads it: none when it is unset or set to nothing, and a refusal for
 * anything that is no positive finite number, which would otherwise let every token in unbounded.
 * Never ignored.
 */
const secondsOf = (setting: string | undefined, refusal: string): SecondsSetting => {
	const given = valueOf(setting);

	if (given === undefined) {
		return {};
	}

	const seconds = Number(given);

	return Number.isFinite(seconds) && seconds > 0 ? { seconds } : { problem: refusal };
};

/** `LOOPBACK_TOKEN_MAX_SECONDS` as the gate's `maxLifetimeSeconds`. */
export const tokenMaxSecondsOf = (setting: string | undefined): SecondsSetting =>
	secondsOf(setting, TOKEN_MAX_SECONDS_REFUSED);

/** `LOOPBACK_AUTH_MAX_AGE_SECONDS` as the gate's `maxAuthAgeSeconds`. */
export const authMaxAgeSecondsOf = (setting: string | undefined): SecondsSetting =>
	secondsOf(setting, AUTH_MAX_AGE_SECONDS_REFUSED);

/** The claim that says whose a JWT is: the one `LOOPBACK_KIND_CLAIM` names, or `kind`. */
const kindClaimOf = (setting: string | undefined): string => valueOf(setting) ?? "kind";

/**
 * A token gate with no tokens to take: every call it is asked to let in is answered as a 500 that
 * says why, as the token gate answers a map it can't trust. Like any token gate, it sends no one to an
 * authorization server.
 */
const tokensRefused = (message: string): Gate => ({
	authenticate: () => Effect.die(new NotConfigured(message)),
	authorizationServers: Effect.succeed([]),
});

/**
 * Settings that choose no gate, or a JWT gate without what it needs: the deployment can say neither
 * who anyone is nor where they sign in, so both are answered as a 500 that says why.
 */
const noGate = (message: string): Gate => {
	const dies = Effect.die(new NotConfigured(message));

	return { authenticate: () => dies, authorizationServers: dies };
};

/** The JWT gate, from its settings, or no gate for the first required one missing. */
const jwtGateFrom = (settings: Settings): Gate => {
	const missing = JWT_REQUIRED.find((name) => valueOf(settings[name]) === undefined);

	if (missing !== undefined) {
		return noGate(missingJwtSetting(missing));
	}

	// Each is set: the defaults are never taken.
	const {
		LOOPBACK_JWKS_URL: jwksUrl = "",
		LOOPBACK_JWT_ISSUER: issuer = "",
		LOOPBACK_JWT_AUDIENCE: audience = "",
		LOOPBACK_SPACE_CLAIM: spaceClaim = "",
	} = settings;

	const { seconds: maxLifetimeSeconds, problem } = tokenMaxSecondsOf(
		settings.LOOPBACK_TOKEN_MAX_SECONDS,
	);

	if (problem !== undefined) {
		return noGate(problem);
	}

	const { seconds: maxAuthAgeSeconds, problem: authProblem } = authMaxAgeSecondsOf(
		settings.LOOPBACK_AUTH_MAX_AGE_SECONDS,
	);

	if (authProblem !== undefined) {
		return noGate(authProblem);
	}

	const nameClaim = valueOf(settings.LOOPBACK_NAME_CLAIM);
	const kindClaim = kindClaimOf(settings.LOOPBACK_KIND_CLAIM);

	const login = {
		jwksUrl,
		issuer,
		audience: audience
			.split(",")
			.map((each) => each.trim())
			.filter((each) => each.length > 0),
		spaceClaim,
	};

	const lived = maxLifetimeSeconds === undefined ? login : { ...login, maxLifetimeSeconds };
	const bounded = maxAuthAgeSeconds === undefined ? lived : { ...lived, maxAuthAgeSeconds };

	return jwtGate({
		...(nameClaim === undefined ? bounded : { ...bounded, nameClaim }),
		// Only the person's own token answers an ask: a token is theirs only when the login says so,
		// and an agent's otherwise, so a login that says nothing lets no agent answer for anyone.
		as: (claims) => (claims[kindClaim] === "person" ? "person" : "agent"),
	});
};

/** The inbox's origin, when `LOOPBACK_INBOX_URL` names one, or why it can't be read. */
interface InboxSetting {
	readonly origin?: string;
	readonly problem?: string;
}

/**
 * `LOOPBACK_INBOX_URL`, read once, by the package's `inboxOriginOf`: the origin it names (none when
 * it is unset or blank), or why it can't be read. The deploy and the build refuse such a value before
 * they build anything, and a Worker given one by hand is answered as any misconfigured deployment is.
 */
export const inboxSetting = (settings: Settings): InboxSetting => {
	try {
		const origin = inboxOriginOf(settings.LOOPBACK_INBOX_URL);

		return origin === undefined ? {} : { origin };
	} catch (error) {
		return {
			problem: `LOOPBACK_INBOX_URL: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
};

/**
 * The gate a deployment's settings choose: the token gate unless `LOOPBACK_JWKS_URL` is set, and the
 * JWT gate when it is. Both, or neither, is a deployment that can't say who anyone is, answered as a
 * 500 that says so; so is an inbox URL that isn't an origin, which the deployment would link every
 * person to.
 */
export const gateFrom = (settings: Settings): Gate => {
	const { problem } = inboxSetting(settings);

	if (problem !== undefined) {
		return noGate(problem);
	}

	const tokens = settings.LOOPBACK_TOKENS;
	const jwks = valueOf(settings.LOOPBACK_JWKS_URL);

	if (valueOf(tokens) !== undefined && jwks !== undefined) {
		return noGate(BOTH_GATES);
	}

	if (jwks !== undefined) {
		return jwtGateFrom(settings);
	}

	if (tokens !== undefined) {
		return tokensGate(tokens);
	}

	return tokensRefused(NO_TOKENS);
};

/**
 * Who a group can hold: behind tokens, each person `LOOPBACK_TOKENS` names, once, as the token gate
 * names them; behind a login, no one, as the login names its people only as they sign in. Settings
 * that choose no gate are every call's 500 already (gateFrom), before anyone is listed.
 */
export const peopleFrom = (settings: Settings): People => {
	const tokens = settings.LOOPBACK_TOKENS;

	if (valueOf(settings.LOOPBACK_JWKS_URL) !== undefined || tokens === undefined) {
		return NO_PEOPLE;
	}

	return tokensPeople(tokens);
};

/**
 * Where a person finds their inbox: this Worker's own origin, where it serves `@loopbacktools/app`,
 * unless `LOOPBACK_INBOX_URL` names another, which serves the app's paths.
 */
export const inboxFrom = (settings: Settings): Inbox => {
	// A value that can't be read is already every call's 500 (gateFrom): it has no origin here.
	const elsewhere = inboxSetting(settings).origin;

	if (elsewhere === undefined) {
		return APP_INBOX;
	}

	return inboxAt(elsewhere);
};
