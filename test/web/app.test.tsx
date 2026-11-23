import { RegistryProvider } from "@effect/atom-react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Predicate } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/web/app.tsx";
import { session, signInAgainAt, tokenAtom } from "../../src/web/session.ts";

/** The owner's two tokens from LOOPBACK_TOKENS: the inbox's, which answers, and their agents'. */
const INBOX = "an-inbox-token-of-at-least-thirty-two-characters";
const AGENTS = "an-agents-token-of-at-least-thirty-two-characters";

/** A token whose whoami doesn't say which kind of credential it is, which the contract requires. */
const UNSAID = "a-token-whose-kind-the-server-does-not-say";

/** What whoami answers for each token the server takes. */
const WHOAMI = new Map([
	[INBOX, { space: "default", actor: { id: "owner" }, role: "owner", credential: "person" }],
	[AGENTS, { space: "default", actor: { id: "owner" }, role: "owner", credential: "agent" }],
	[UNSAID, { space: "default", actor: { id: "owner" } }],
]);

/**
 * A server that opens the default space for the tokens in `WHOAMI`, and refuses everything else.
 * Its first whoamis answer `first` instead, in turn: a status, or 0 for one that never reached it.
 */
const serving = (...first: ReadonlyArray<number>) => {
	const seen: Array<{ url: string; authorization: string | null }> = [];
	const ahead = [...first];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = Predicate.isString(input) ? input : "href" in input ? input.href : input.url;
		const authorization = new Headers(init?.headers).get("Authorization");
		seen.push({ url, authorization });
		const isWhoami = url.endsWith("/api/v1/whoami");
		const instead = isWhoami ? ahead.shift() : undefined;

		if (instead === 0) {
			throw new TypeError("Failed to fetch");
		}

		if (instead !== undefined) {
			return Response.json({ code: "unavailable", message: "Not now." }, { status: instead });
		}

		const token = authorization?.replace(/^Bearer /, "");
		const whoami = token === undefined ? undefined : WHOAMI.get(token);

		return isWhoami && whoami !== undefined
			? Response.json(whoami)
			: Response.json({ code: "auth.unauthorized", message: "No." }, { status: 401 });
	});

	return seen;
};

/** The app at `path`, holding `token`. */
const open = (path: string, token: string | null) => {
	window.history.replaceState(null, "", path);
	render(
		<RegistryProvider initialValues={[[tokenAtom, token]]}>
			<App />
		</RegistryProvider>,
	);
};

const here = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

/** Signs in on the token page with `token`. */
const signIn = async (user: ReturnType<typeof userEvent.setup>, token: string) => {
	await user.type(await screen.findByLabelText("Inbox token"), token);
	await user.click(screen.getByRole("button", { name: "Sign in" }));
};

/** Storage that refuses what it is asked to write. */
const refuse = () => {
	throw new DOMException("blocked", "SecurityError");
};

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	localStorage.clear();
});

describe("the self-hosted app", () => {
	it("asks for the person's inbox token from LOOPBACK_TOKENS, asking the server nothing", async () => {
		const seen = serving();
		open("/", null);
		expect(await screen.findByLabelText("Inbox token")).toBeInTheDocument();
		expect(
			screen.getByText(/Your inbox token, from LOOPBACK_TOKENS when Loopback was deployed\./),
		).toBeInTheDocument();
		expect(seen).toEqual([]);
	});

	it("takes the inbox token, opens the ask and owner a link named, and forgets the token on signing out", async () => {
		const user = userEvent.setup();
		serving();
		open("/w/default/asks/ask-1?owner=ada", null);
		await signIn(user, INBOX);
		await waitFor(() => expect(here()).toBe("/w/default/asks/ask-1?owner=ada"));
		expect(localStorage.getItem("loopback.token")).toBe(INBOX);

		await user.click(await screen.findByRole("button", { name: "Account" }));
		await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
		expect(await screen.findByLabelText("Inbox token")).toBeInTheDocument();
		expect(localStorage.getItem("loopback.token")).toBeNull();
	});

	it("refuses an agents token at sign-in, in words that fit tokens and a login alike, and never stores it", async () => {
		const user = userEvent.setup();
		const seen = serving();
		open("/w/default/asks/ask-1?owner=owner", null);
		await signIn(user, AGENTS);
		expect(
			await screen.findByText(
				"That's an agent's token, which can ask but never answer. Sign in with your inbox's own token, the one that answers.",
			),
		).toBeInTheDocument();
		// The server was asked, and said it is an agent's.
		expect(seen.some((call) => call.authorization === `Bearer ${AGENTS}`)).toBe(true);
		expect(localStorage.getItem("loopback.token")).toBeNull();
		// Still the token page: nothing opened with the agents token.
		expect(screen.getByLabelText("Inbox token")).toBeInTheDocument();
		expect(here()).toBe("/sign-in?next=%2Fw%2Fdefault%2Fasks%2Fask-1%3Fowner%3Downer");
		expect(screen.queryByText("That's an agent's token")).toBeNull();

		// The inbox token after it is taken.
		await user.clear(screen.getByLabelText("Inbox token"));
		await signIn(user, INBOX);
		await waitFor(() => expect(here()).toBe("/w/default/asks/ask-1?owner=owner"));
		expect(localStorage.getItem("loopback.token")).toBe(INBOX);
	});

	it("refuses a token whose whoami doesn't say its kind, as the contract requires it, and never stores it", async () => {
		const user = userEvent.setup();
		serving();
		open("/", null);
		await signIn(user, UNSAID);
		expect(
			await screen.findByText("Loopback answered 200 with a body that could not be read."),
		).toBeInTheDocument();
		expect(localStorage.getItem("loopback.token")).toBeNull();
		expect(screen.getByLabelText("Inbox token")).toBeInTheDocument();
		expect(here()).toBe("/sign-in?next=%2F");
	});

	it("turns away an agents token the browser already held, and signs out to the token page", async () => {
		const user = userEvent.setup();
		serving();
		// A token kept here before LOOPBACK_TOKENS made it someone's agents token.
		localStorage.setItem("loopback.token", AGENTS);
		open("/w/default", AGENTS);
		expect(await screen.findByText("That's an agent's token")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Sign out" }));
		expect(await screen.findByLabelText("Inbox token")).toBeInTheDocument();
		expect(localStorage.getItem("loopback.token")).toBeNull();
	});

	it("stays signed in when the first whoami meets the network", async () => {
		serving(0);
		open("/w/default", INBOX);
		expect(await screen.findByRole("button", { name: "Account" })).toBeInTheDocument();
		expect(here()).toBe("/w/default");
		expect(screen.queryByLabelText("Inbox token")).toBeNull();
	});

	it("signs in with the same token it held after a refusal took it to the sign-in form", async () => {
		const user = userEvent.setup();
		// Refused while LOOPBACK_TOKENS was without it, then put back.
		serving(401);
		open("/w/default", INBOX);
		await signIn(user, INBOX);
		await waitFor(() => expect(here()).toBe("/w/default"));
		expect(await screen.findByRole("button", { name: "Account" })).toBeInTheDocument();
		expect(localStorage.getItem("loopback.token")).toBe(INBOX);
	});

	it.each([401, 403])(
		"asks for a token when the stored one is refused with a %i",
		async (status) => {
			serving(status);
			open("/w/default", INBOX);
			expect(await screen.findByLabelText("Inbox token")).toBeInTheDocument();
			expect(here()).toBe("/sign-in?next=%2Fw%2Fdefault");
		},
	);

	it("shows why when whoami fails for another reason, keeping the token, and tries again", async () => {
		const user = userEvent.setup();
		serving(400);
		open("/w/default", INBOX);
		expect(await screen.findByText("Not now.")).toBeInTheDocument();
		expect(screen.queryByLabelText("Inbox token")).toBeNull();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(await screen.findByRole("button", { name: "Account" })).toBeInTheDocument();
		expect(here()).toBe("/w/default");
	});

	it("signs out from a failure that trying again can't mend", async () => {
		const user = userEvent.setup();
		// A token kept from before whoami had to say its kind.
		serving();
		localStorage.setItem("loopback.token", UNSAID);
		open("/w/default", UNSAID);
		expect(
			await screen.findByText("Loopback answered 200 with a body that could not be read."),
		).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Sign out" }));
		expect(await screen.findByLabelText("Inbox token")).toBeInTheDocument();
		expect(localStorage.getItem("loopback.token")).toBeNull();
	});

	it("signs in again by forgetting the token and loading the sign-in page, back to a path in the app", () => {
		const assign = vi.fn();
		vi.stubGlobal("location", { assign });
		localStorage.setItem("loopback.token", INBOX);

		void session.reauthenticate("/w/default/groups?tab=members");

		expect(localStorage.getItem("loopback.token")).toBeNull();
		expect(assign).toHaveBeenCalledExactlyOnceWith(
			"/sign-in?next=%2Fw%2Fdefault%2Fgroups%3Ftab%3Dmembers&fresh=1",
		);
	});

	it("still forgets the token when storage refuses to remove it, and still loads the sign-in page", () => {
		const assign = vi.fn();
		vi.stubGlobal("location", { assign });
		localStorage.setItem("loopback.token", INBOX);
		vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
			throw new DOMException("blocked", "SecurityError");
		});

		void session.reauthenticate("/w/default");

		// What the sign-in page's reload would read: nothing that signs the person in.
		expect(localStorage.getItem("loopback.token") || null).toBeNull();
		expect(assign).toHaveBeenCalledExactlyOnceWith("/sign-in?next=%2Fw%2Fdefault&fresh=1");
	});

	it("asks for a fresh sign-in after signing in again, though storage reads and refuses both writes", async () => {
		const assign = vi.fn();
		vi.stubGlobal("location", { assign });
		localStorage.setItem("loopback.token", INBOX);

		vi.spyOn(Storage.prototype, "removeItem").mockImplementation(refuse);

		vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);

		void session.reauthenticate("/w/default/groups?tab=members");

		// The page the person is sent to, loaded afresh, with the stale token still readable.
		const target = String(assign.mock.calls[0]?.[0]);
		vi.unstubAllGlobals();
		expect(localStorage.getItem("loopback.token")).toBe(INBOX);
		const seen = serving();
		window.history.replaceState(null, "", target);
		render(
			<RegistryProvider>
				<App />
			</RegistryProvider>,
		);

		expect(await screen.findByLabelText("Inbox token")).toBeInTheDocument();
		expect(seen).toEqual([]);
		expect(here()).toBe(target);
		expect(target).toContain("next=%2Fw%2Fdefault%2Fgroups%3Ftab%3Dmembers");
	});

	it.each(["//evil.example", "https://evil.example/", String.raw`/a\b`, ""])(
		"sends nothing but a path in the app back from signing in again: %j",
		(next) => {
			expect(signInAgainAt(next)).toBe("/sign-in?next=%2F&fresh=1");
		},
	);
});
