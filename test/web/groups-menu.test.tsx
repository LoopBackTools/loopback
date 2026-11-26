import { RegistryProvider } from "@effect/atom-react";
import { DEFAULT_SPACE } from "@loopbacktools/server/edge";
import type { Access } from "@loopbacktools/server/edge";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Effect, Predicate } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/web/app.tsx";
import { tokenAtom } from "../../src/web/session.ts";
import { peopleFrom } from "../../src/settings.ts";
import type { Settings } from "../../src/settings.ts";

/** The owner's inbox token, which answers, and Ada's, from LOOPBACK_TOKENS. */
const INBOX = "an-inbox-token-of-at-least-thirty-two-characters";
const ADA = "adas-inbox-token-of-at-least-thirty-two-characters";

/** A deployment behind tokens: the owner and Ada, each with their two tokens. */
const TOKENS: Settings = {
	LOOPBACK_TOKENS: JSON.stringify({
		owner: { inbox: INBOX, agents: "an-agents-token-of-at-least-thirty-two-characters" },
		ada: { inbox: ADA, agents: "adas-agents-token-of-at-least-thirty-two-characters" },
	}),
};

/** A deployment behind a login of its own, which names its people only as they sign in. */
const LOGIN: Settings = {
	LOOPBACK_JWKS_URL: "https://login.example/.well-known/jwks.json",
	LOOPBACK_JWT_ISSUER: "https://login.example",
	LOOPBACK_JWT_AUDIENCE: "loopback",
};

/** What the gate says of the owner, signed in: the one space this deployment holds. */
const OWNER: Access = {
	workspace: DEFAULT_SPACE,
	space: DEFAULT_SPACE,
	actor: { id: "owner" },
	role: "owner",
	as: "person",
};

/** The workspace's one group, holding the owner and Ada. */
const DESIGN = { id: "g-design", name: "Design", members: ["owner", "ada"] };

/**
 * A server with `settings`, the owner signed in: its whoami, its groups, and its people as this
 * Worker lists them for those settings (src/settings.ts, `peopleFrom`). Everything else is refused.
 */
const serving = (settings: Settings) => {
	const people = Effect.runSync(peopleFrom(settings).list(OWNER));

	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = Predicate.isString(input) ? input : "href" in input ? input.href : input.url;
		const { pathname } = new URL(url);
		const method = init?.method ?? "GET";

		if (pathname === "/api/v1/whoami") {
			return Response.json({
				space: DEFAULT_SPACE,
				actor: OWNER.actor,
				role: OWNER.role,
				credential: "person",
			});
		}

		if (pathname === "/api/v1/groups" && method === "GET") {
			return Response.json({ groups: [DESIGN] });
		}

		if (pathname === "/api/v1/people" && method === "GET") {
			return Response.json({ people });
		}

		return Response.json({ code: "auth.unauthorized", message: "No." }, { status: 401 });
	});
};

/** The app at `path`, holding the owner's token. */
const open = (path: string) => {
	window.history.replaceState(null, "", path);
	render(
		<RegistryProvider initialValues={[[tokenAtom, INBOX]]}>
			<App />
		</RegistryProvider>,
	);
};

const here = () => `${window.location.pathname}${window.location.search}`;

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
});

describe("Groups in the self-hosted app", () => {
	it("the account menu has Groups, which opens the Groups list", async () => {
		const user = userEvent.setup();
		serving(TOKENS);
		open(`/w/${DEFAULT_SPACE}`);

		await user.click(await screen.findByRole("button", { name: "Account" }));
		await user.click(await screen.findByRole("menuitem", { name: "Groups" }));

		await waitFor(() => expect(here()).toBe(`/w/${DEFAULT_SPACE}/groups`));
		expect(await screen.findByRole("heading", { name: "Groups", level: 1 })).toBeInTheDocument();
		const list = await screen.findByRole("list", { name: "Groups" });
		expect(within(list).getByText("Design")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "New group" })).toBeInTheDocument();
	});

	it("with LOOPBACK_JWKS_URL the Groups page says there is no list of people", async () => {
		serving(LOGIN);
		open(`/w/${DEFAULT_SPACE}/groups`);

		expect(
			await screen.findByText(
				"This Loopback signs people in through your own identity provider, so it doesn't have a list of people to put in a group. Share threads with everyone instead.",
			),
		).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Groups", level: 1 })).toBeInTheDocument();
		expect(screen.queryByRole("list", { name: "Groups" })).toBeNull();
		expect(screen.queryByRole("button", { name: "New group" })).toBeNull();
	});
});
