import {
	APP_INBOX,
	type Gate,
	type Inbox,
	jwtGate,
	NotConfigured,
	tokensGate,
} from "@loopbacktools/server/edge";
import { Effect } from "effect";
import { inboxOrigin } from "./inbox-origin.ts";

/**
 * This Worker's settings, which are its composition's choices: who may use it, and where its inbox
 * is. Read by the Worker from its environment, and by the deploy before it deploys anything, so both
 * refuse with the same words, which name a setting and never a token.
 */
export interface Settings {
	/** Who may use this Loopback: a JSON object from each person's id to their token. */
	readonly LOOPBACK_TOKENS?: string;
	/** The one token a deployment took before `LOOPBACK_TOKENS`, read only to say how to move off it. */
	readonly LOOPBACK_TOKEN?: string;
	/** The JWT gate's settings, for a space per tenant behind a login of the deployment's own. */
	readonly LOOPBACK_JWKS_URL?: string;
	readonly LOOPBACK_JWT_ISSUER?: string;
	/** The audiences a token may be for, between commas. */
	readonly LOOPBACK_JWT_AUDIENCE?: string;
	readonly LOOPBACK_SPACE_CLAIM?: string;
	readonly LOOPBACK_NAME_CLAIM?: string;
	/**
	 * The origin the inbox is served from, when it isn't this Worker: set, the Worker serves the API
	 * alone, and links to the inbox's `/w/<space>` paths there.
	 */
	readonly LOOPBACK_INBOX_URL?: string;
}

/** What a deployment with no tokens is told. */
export const NO_TOKENS =
	'LOOPBACK_TOKENS is not set. Deploy with it in a secrets file (`cf deploy --secrets-file <file>`), as {"owner": "<token>"} with a token from `openssl rand -hex 32`, or set LOOPBACK_JWKS_URL and the other JWT settings for a space per tenant.';

/** What a deployment with only the one token of 0.7 is told. */
export const OLD_TOKEN =
	'LOOPBACK_TOKEN is replaced by LOOPBACK_TOKENS: put your token in it as {"owner": "<token>"} and deploy again.';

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

/** A setting's value, or `undefined` when it is not set or set to nothing. */
const valueOf = (value: string | undefined) => (value === "" ? undefined : value);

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
	if (missing !== undefined) return noGate(missingJwtSetting(missing));
	// Each is set: the defaults are never taken.
	const {
		LOOPBACK_JWKS_URL: jwksUrl = "",
		LOOPBACK_JWT_ISSUER: issuer = "",
		LOOPBACK_JWT_AUDIENCE: audience = "",
		LOOPBACK_SPACE_CLAIM: spaceClaim = "",
	} = settings;
	const nameClaim = valueOf(settings.LOOPBACK_NAME_CLAIM);
	return jwtGate({
		jwksUrl,
		issuer,
		audience: audience
			.split(",")
			.map((each) => each.trim())
			.filter((each) => each.length > 0),
		spaceClaim,
		...(nameClaim === undefined ? {} : { nameClaim }),
	});
};

/**
 * `LOOPBACK_INBOX_URL`, read once: the origin it names (none when it is unset), or why it can't be
 * read. The deploy refuses such a value before it builds anything, and a Worker given one by hand is
 * answered as any misconfigured deployment is.
 */
const inboxSetting = (
	settings: Settings,
): { readonly origin?: string; readonly problem?: string } => {
	try {
		const origin = inboxOrigin(settings.LOOPBACK_INBOX_URL);
		return origin === undefined ? {} : { origin };
	} catch (error) {
		return { problem: error instanceof Error ? error.message : String(error) };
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
	if (problem !== undefined) return noGate(problem);
	const tokens = settings.LOOPBACK_TOKENS;
	const jwks = valueOf(settings.LOOPBACK_JWKS_URL);
	if (valueOf(tokens) !== undefined && jwks !== undefined) return noGate(BOTH_GATES);
	if (jwks !== undefined) return jwtGateFrom(settings);
	if (tokens !== undefined) return tokensGate(tokens);
	if (valueOf(settings.LOOPBACK_TOKEN) !== undefined) return tokensRefused(OLD_TOKEN);
	return tokensRefused(NO_TOKENS);
};

/**
 * Where a person finds their inbox: this Worker's own origin, where it serves `@loopbacktools/app`,
 * unless `LOOPBACK_INBOX_URL` names another, which serves the app's paths.
 */
export const inboxFrom = (settings: Settings): Inbox => {
	// A value that can't be read is already every call's 500 (gateFrom): it has no origin here.
	const elsewhere = inboxSetting(settings).origin;
	if (elsewhere === undefined) return APP_INBOX;
	return {
		home: () => elsewhere,
		url: (link) => APP_INBOX.url({ ...link, origin: elsewhere }),
	};
};
