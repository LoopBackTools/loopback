import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { safeNext } from "@loopbacktools/app";
import type { Session, Workspaces } from "@loopbacktools/app";
import { make } from "@loopbacktools/client";
import type { ApiError, LoopbackApi } from "@loopbacktools/client";
import { Effect, Schedule } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { SignIn } from "./sign-in.tsx";

const TOKEN_KEY = "loopback.token";

/** The mark `reauthenticate` puts on the sign-in page's address: what is stored there is not read. */
const FRESH_PARAM = "fresh";

/** Whether this page is the sign-in page a fresh sign-in was asked for, whatever storage holds. */
const asksForFreshSignIn = (): boolean =>
	location.pathname === "/sign-in" && new URLSearchParams(location.search).has(FRESH_PARAM);

const readToken = (): string | null => {
	if (asksForFreshSignIn()) {
		return null;
	}

	try {
		// A blank value is a token that was forgotten where it could not be removed.
		return localStorage.getItem(TOKEN_KEY) || null;
	} catch {
		return null;
	}
};

/**
 * Forgets the stored token. Storage that refuses to remove it is made to hold nothing in its place,
 * so a reload cannot read a stale credential back in; storage that refuses that too throws.
 */
const forget = () => {
	try {
		localStorage.removeItem(TOKEN_KEY);
	} catch {
		localStorage.setItem(TOKEN_KEY, "");
	}
};

/** Remembers the token in this browser, or forgets it. */
const storeToken = (token: string | null) => {
	try {
		if (token === null) {
			forget();
		} else {
			localStorage.setItem(TOKEN_KEY, token);
		}
	} catch {
		// Storage can be unavailable (a private window); the token then lasts for this tab only.
	}
};

/**
 * The token this inbox connects with, if it has one. Setting it remembers it in this browser, so the
 * two never disagree. Kept for the whole session, read or not.
 */
export const tokenAtom = Atom.keepAlive(
	Atom.writable(
		(): string | null => readToken(),
		(ctx, token: string | null) => {
			storeToken(token);
			ctx.setSelf(token);
		},
	),
);

/** A client that signs its requests in with the token. */
const clientFor = (token: string): LoopbackApi => make({ baseUrl: location.origin, token });

/** A whoami that never reached Loopback, or met it failing: worth asking again. */
const isTransient = (error: ApiError) => error.status === 0 || error.status >= 500;

/** A token Loopback refused: the one failure that means nobody is signed in. */
const isRefused = (error: ApiError) => error.status === 401 || error.status === 403;

/**
 * The token this page holds, and the space it opens. `null` with no token, or one Loopback refused.
 * A blip is asked again, a few times and further apart; any other failure stays one, for the page to
 * show.
 */
export const sessionAtom = Atom.make((get) => {
	const token = get(tokenAtom);

	if (token === null) {
		return Effect.succeed(null);
	}

	const client = clientFor(token);

	return client.whoami.pipe(
		Effect.retry({
			while: isTransient,
			schedule: Schedule.exponential("500 millis").pipe(Schedule.jittered),
			times: 5,
		}),
		Effect.map((whoami) => ({ token, client, space: whoami.space })),
		Effect.catchIf(isRefused, () => Effect.succeed(null)),
	);
});

/**
 * Why the sign-in page refuses an agent's token, in words that fit either gate: an agents token from
 * `LOOPBACK_TOKENS`, or a login's token without the kind claim.
 */
export const AGENTS_TOKEN =
	"That's an agent's token, which can ask but never answer. Sign in with your inbox's own token, the one that answers.";

/**
 * Checks a token before keeping it: the space it opens, or why it was refused. Only the person's own
 * token is kept, as whoami's `credential` names it: an agents token is refused here, before it is
 * stored, and so is one whose whoami doesn't say, which the client can't read.
 */
export const signInAtom = Atom.fn((token: string) =>
	Effect.flatMap(clientFor(token).whoami, (whoami) =>
		whoami.credential === "person"
			? Effect.succeed({ token, space: whoami.space })
			: Effect.fail(new Error(AGENTS_TOKEN)),
	),
);

/** The page's session: `undefined` until it is known, `null` when nothing signs the page in. */
const useCurrent = () => {
	const current = useAtomValue(sessionAtom);

	return AsyncResult.isSuccess(current) ? current.value : undefined;
};

/**
 * What the app says to someone whose page holds an agent's token, which answers nothing, as the
 * app's `Session.agentCredential` takes it: in this deployment's words, since its people sign in with
 * their inbox token.
 */
const AGENT_CREDENTIAL = {
	title: "That's an agent's token",
	description:
		"Agents ask with it, and only you can answer. Sign in with your inbox token instead.",
};

/**
 * Where a fresh sign-in goes: the sign-in page, which sends the person on to `next` once they have
 * pasted their token, kept to a path in the app as the app keeps it. It is marked as asking for a
 * fresh one, so it reads no stored token, however storage answers: the old one never reaches `next`.
 */
export const signInAgainAt = (next: string) =>
	`/sign-in?next=${encodeURIComponent(safeNext(next))}&${FRESH_PARAM}=1`;

/**
 * A fresh sign-in, in this page's own terms: forget the token it holds, which is what signs it in,
 * and load the sign-in page, which asks for one and sends the person back to `next`. The page is
 * loaded in full so nothing of the old session stays in memory. This is the token gate's inbox,
 * whose tokens never go stale (LOOPBACK_AUTH_MAX_AGE_SECONDS is the JWT gate's, and a JWT-gated
 * deployment serves the API alone, its inbox elsewhere), so the server never asks for it.
 */
const reauthenticate = (next: string) => {
	storeToken(null);
	location.assign(signInAgainAt(next));
};

/** Signed in with the token pasted on the sign-in page. */
export const session: Session = {
	agentCredential: AGENT_CREDENTIAL,
	useSignedIn: () => {
		const current = useCurrent();
		const setToken = useAtomSet(tokenAtom);

		if (current === null || current === undefined) {
			return current;
		}

		return { signOut: () => setToken(null) };
	},
	SignIn,
	reauthenticate,
};

/** The one space the page's credential opens. */
export const workspaces: Workspaces = {
	useList: () => {
		const current = useCurrent();

		return current === null || current === undefined
			? undefined
			: [{ id: current.space, name: "Inbox" }];
	},
	useClient: () => {
		const current = useCurrent();

		if (current === null || current === undefined) {
			throw new Error("The inbox opened before the page was signed in.");
		}

		return current.client;
	},
};
