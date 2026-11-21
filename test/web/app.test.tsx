import { RegistryProvider } from "@effect/atom-react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/web/app.ts";
import { tokenAtom } from "../../src/web/session.ts";

/** The owner's two tokens from LOOPBACK_TOKENS: the inbox's, which answers, and their agents'. */
const INBOX = "an-inbox-token-of-at-least-thirty-two-characters";
const AGENTS = "an-agents-token-of-at-least-thirty-two-characters";

/** A token whose whoami doesn't say which kind of credential it is, which the contract requires. */
const UNSAID = "a-token-whose-kind-the-server-does-not-say";

/** What whoami answers for each token the server takes. */
const WHOAMI: Readonly<Record<string, object>> = {
	[INBOX]: { space: "default", actor: { id: "owner" }, role: "owner", credential: "person" },
	[AGENTS]: { space: "default", actor: { id: "owner" }, role: "owner", credential: "agent" },
	[UNSAID]: { space: "default", actor: { id: "owner" } },
};

/**
 * A server that opens the default space for the tokens in `WHOAMI`, and for no token at all when
 * `vouched`, as a Worker in front that signs its callers in does. It refuses everything else.
 */
const serving = ({ vouched }: { vouched: boolean }) => {
	const seen: Array<{ url: string; authorization: string | null }> = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		// oxlint-disable-next-line @nkzw/no-instanceof -- fetch is given a string, a URL or a Request, told apart by class.
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const authorization = new Headers(init?.headers).get("Authorization");
		seen.push({ url, authorization });
		const token = authorization?.replace(/^Bearer /, "");
		const whoami =
			token === undefined
				? vouched
					? WHOAMI[INBOX]
					: undefined
				: Object.hasOwn(WHOAMI, token)
					? WHOAMI[token]
					: undefined;
		return url.endsWith("/api/v1/whoami") && whoami !== undefined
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

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
});

describe("the self-hosted app", () => {
	it("opens the inbox at once when the page's host has signed the person in", async () => {
		const user = userEvent.setup();
		const seen = serving({ vouched: true });
		open("/", null);
		expect(await screen.findByText("Connecting")).toBeInTheDocument();
		expect(here()).toBe("/w/default");
		expect(screen.queryByLabelText("Inbox token")).toBeNull();
		// The host owns the session, so there is nothing here to sign out of.
		await user.click(await screen.findByRole("button", { name: "Account" }));
		expect(await screen.findByRole("menuitem", { name: "Connect an agent" })).toBeInTheDocument();
		expect(screen.queryByRole("menuitem", { name: "Sign out" })).toBeNull();
		expect(seen.find((call) => call.url.endsWith("/whoami"))?.authorization).toBeNull();
	});

	it("asks for the person's inbox token from LOOPBACK_TOKENS", async () => {
		serving({ vouched: false });
		open("/", null);
		expect(await screen.findByLabelText("Inbox token")).toBeInTheDocument();
		expect(
			screen.getByText(/Your inbox token, from LOOPBACK_TOKENS when Loopback was deployed\./),
		).toBeInTheDocument();
	});

	it("takes the inbox token, opens the ask and owner a link named, and forgets the token on signing out", async () => {
		const user = userEvent.setup();
		serving({ vouched: false });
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
		const seen = serving({ vouched: false });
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
		serving({ vouched: false });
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
		serving({ vouched: false });
		// A token kept here before LOOPBACK_TOKENS made it someone's agents token.
		localStorage.setItem("loopback.token", AGENTS);
		open("/w/default", AGENTS);
		expect(await screen.findByText("That's an agent's token")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Sign out" }));
		expect(await screen.findByLabelText("Inbox token")).toBeInTheDocument();
		expect(localStorage.getItem("loopback.token")).toBeNull();
	});

	it("asks for the token again when the one it holds is refused", async () => {
		serving({ vouched: false });
		open("/", "a-token-that-was-rotated-away-since-then");
		expect(await screen.findByLabelText("Inbox token")).toBeInTheDocument();
	});
});
