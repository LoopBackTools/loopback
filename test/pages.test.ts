import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, relative, resolve as resolvePath } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { checkHead } from "@loopbacktools/app/shell";
import { policyProblems } from "@loopbacktools/inbox/policy";
import { WORKER_FIRST } from "@loopbacktools/server/edge";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createBuilder, preview } from "vite";
import type { PreviewServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch } from "./chrome.ts";
import type { Chrome } from "./chrome.ts";

/**
 * The inbox's pages as a deployment serves them: `vite build`, as `cf deploy` builds, then the built
 * Worker served by `vite preview`, which runs it in the Workers runtime with its assets, applying
 * public/_headers as Cloudflare does. Every file the build writes is served under the content
 * security policy, and only the routes the Worker answers first are not, none of which is a page.
 * In a browser, the inbox draws no outside image of an agent's, the policy is the second defence
 * for one that is put in the page anyway, a Mermaid diagram draws under it, and a dot diagram shows
 * its source.
 */

const root = resolvePath(import.meta.dirname, "..");

/** A dot diagram's source, which the inbox shows as words and draws nothing of. */
const DOT = "digraph { agent -> inbox -> person }";

/**
 * Every path the Worker answers before its assets are looked in: each the edge serves, as the server
 * publishes them (`WORKER_FIRST`), and this deployment's own, everything under `/api/` and
 * `/.well-known/`, so an API path the edge doesn't serve, or a client probing for OAuth or any other
 * metadata, gets the Worker's JSON 404 (cloudflare.config.ts).
 */
const OWN_FIRST = ["/api/*", "/.well-known/*"];

/** A path a `run_worker_first` pattern takes: `/x/*` takes one under `/x/`, any other itself. */
const pathIn = (pattern: string) =>
	pattern.endsWith("/*") ? `${pattern.slice(0, -1)}any` : pattern;

/** Whether a `run_worker_first` pattern takes a path: `/x/*` by prefix, any other exactly. */
const takes = (pattern: string, path: string) =>
	pattern.endsWith("/*") ? path.startsWith(pattern.slice(0, -1)) : path === pattern;

/** A request to each of those paths, and to the API's whoami and document under the first. */
const WORKER_ROUTES = [
	...new Set([...WORKER_FIRST, ...OWN_FIRST].map(pathIn)),
	"/api/v1/whoami",
	"/api/v1/openapi.json",
];

/** The inbox's pages, as a person opens them: every route of the app, ids and owner filled in. */
const PAGES = [
	"/",
	"/sign-in?next=%2Fw%2Fdefault",
	"/w/default",
	"/w/default/asks/x1?owner=owner",
	"/w/default/connect",
	// A path the app doesn't know, which it answers with "Nothing here".
	"/nothing/here",
];

const TOKENS = {
	owner: {
		inbox: "0123456789abcdef0123456789abcdef-pages-inbox",
		agents: "0123456789abcdef0123456789abcdef-pages-agents",
	},
};

let server: PreviewServer | undefined;

/** Where the preview keeps its Durable Objects and buckets: a folder of its own, not `pnpm dev`'s. */
let state = "";
let origin = "";

/** Every file the build wrote for the assets, as the path it is served at. */
let files: ReadonlyArray<string> = [];

/** The part of the Worker's config the build writes that these tests read. */
interface Built {
	readonly assets?: { readonly runWorkerFirst?: ReadonlyArray<string> };
}

/** The Worker's own config, as the build wrote it. */
let built: Built = {};
const saved = { ...process.env };

/** Every file under `folder`, its path from there. */
const walk = (folder: string, under = folder): ReadonlyArray<string> =>
	readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory()
			? walk(join(folder, entry.name), under)
			: [relative(under, join(folder, entry.name))],
	);

beforeAll(async () => {
	for (const name of Object.keys(process.env)) {
		if (name.startsWith("LOOPBACK_")) {
			delete process.env[name];
		}
	}

	Object.assign(process.env, { LOOPBACK_PLAN: "free", LOOPBACK_TOKENS: JSON.stringify(TOKENS) });
	const builder = await createBuilder({ root, logLevel: "error" });
	await builder.buildApp();
	const assets = builder.environments["client"]?.config.build.outDir;

	if (assets === undefined) {
		throw new Error("The build has no client environment.");
	}

	files = walk(assets).filter((file) => !["_headers", "_redirects"].includes(file));
	built = JSON.parse(readFileSync(join(assets, "..", "worker.config.json"), "utf8"));
	// The build's own Worker and assets, served as `vite preview` serves them, with only the
	// Cloudflare plugin: the rest of vite.config.ts is for the dev server and the build. Its state
	// goes in a folder of its own, so the asks made here never reach `pnpm dev`'s inbox.
	state = mkdtempSync(join(tmpdir(), "loopback-pages-state-"));
	server = await preview({
		root,
		configFile: false,
		logLevel: "error",
		plugins: [cloudflare({ persistState: { path: state } })],
		preview: { port: 0, host: "127.0.0.1", open: false },
	});
	// SAFETY: a server listening on a TCP port has an AddressInfo address.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a listening HTTP server's address, an AddressInfo; checking it would add a refusal.
	const address = server.httpServer.address() as AddressInfo | null;

	if (address === null) {
		throw new Error("The preview server isn't listening.");
	}

	origin = `http://127.0.0.1:${address.port}`;
}, 180_000);

afterAll(async () => {
	await server?.close();

	if (state !== "") {
		rmSync(state, { recursive: true, force: true });
	}

	for (const name of Object.keys(process.env)) {
		if (!(name in saved)) {
			delete process.env[name];
		}
	}

	Object.assign(process.env, saved);
});

/** What the deployment answers a browser opening `path`, and the body it answers with. */
const navigate = async (path: string) => {
	const response = await fetch(`${origin}${path}`, {
		headers: { Accept: "text/html", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" },
	});

	return { response, body: await response.text() };
};

/** Expects the inbox's policy (`INBOX_POLICY`) on `response`, once, with the headers beside it. */
const expectPolicy = (response: Response) => {
	const policy = response.headers.get("content-security-policy");
	expect(policyProblems(policy)).toEqual([]);
	// Nothing of Graphviz's is left in it: no WebAssembly, and no worker.
	expect(policy ?? "").not.toMatch(/'wasm-unsafe-eval'|worker-src/);
	// Two rules setting the header join their policies with a comma, and both are enforced.
	expect(policy ?? "").not.toContain(",");
	expect(response.headers.get("x-content-type-options")).toBe("nosniff");
	expect(response.headers.get("referrer-policy")).toBe("no-referrer");
};

describe("the inbox's pages", () => {
	it("are what the Worker serves for anything it doesn't answer first", () => {
		const first = built.assets?.runWorkerFirst ?? [];

		// Every path the edge serves, and this deployment's own, reach the Worker; no other does.
		for (const pattern of [...WORKER_FIRST, ...OWN_FIRST]) {
			expect(
				first.some((each) => takes(each, pathIn(pattern))),
				pattern,
			).toBe(true);
		}

		expect(
			first.filter(
				(each) => ![...WORKER_FIRST, ...OWN_FIRST].some((pattern) => takes(pattern, pathIn(each))),
			),
		).toEqual([]);
		// The build wrote the page, its scripts and styles.
		expect(files).toEqual(expect.arrayContaining(["index.html", "favicon.svg"]));
	});

	it.each(PAGES)(
		"serve %s as the inbox's page, its head the app's, under the policy",
		async (path) => {
			const { response, body } = await navigate(path);
			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toMatch(/^text\/html/);
			expect(checkHead(body)).toEqual([]);
			expectPolicy(response);
		},
	);

	it("serve every file the build wrote under the policy", async () => {
		for (const file of files) {
			// oxlint-disable-next-line no-await-in-loop -- each built file is fetched once the last is read: fetched at once, they would reach the preview's Worker together, and a failing one would no longer stop the rest.
			const response = await fetch(`${origin}/${file}`);
			// oxlint-disable-next-line no-await-in-loop -- the file's body, read before the next file is fetched.
			await response.arrayBuffer();
			expect(response.status, file).toBe(200);
			expectPolicy(response);
		}
	});

	it.each(WORKER_ROUTES)("leave %s to the Worker, which answers it with no page", async (path) => {
		const { response } = await navigate(path);
		expect(response.headers.get("content-type") ?? "").not.toMatch(/html/);
		expect(response.headers.get("content-security-policy")).toBeNull();
	});

	it("keep Graphviz out of public/_headers: its policy has no WebAssembly and no worker, and says why of neither", () => {
		expect(readFileSync(join(root, "public/_headers"), "utf8")).not.toMatch(
			/'wasm-unsafe-eval'|worker-src|Graphviz/,
		);
	});

	it("answer an /api/ path the edge doesn't serve with the Worker's JSON 404, not the page", async () => {
		const { response, body } = await navigate("/api/v2/nothing-here");
		expect(response.status).toBe(404);
		expect(response.headers.get("content-type")).toMatch(/^application\/(?:problem\+)?json/);
		expect(body).not.toContain('<div id="root">');
	});
});

describe("the inbox's page in a browser", () => {
	let chrome: Chrome | undefined;
	let outside: Server | undefined;
	/** Every request the outside origin got. */
	const reached: Array<string> = [];

	beforeAll(async () => {
		// An origin of somewhere else's, which logs what reaches it and answers with a picture.
		const picture = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
			"base64",
		);

		outside = createServer((request, response) => {
			reached.push(`${request.method} ${request.url}`);
			response.writeHead(200, { "Content-Type": "image/png" }).end(picture);
		});
		await new Promise<void>((resolve) => {
			outside?.listen(0, "127.0.0.1", resolve);
		});
		chrome = await launch();
	}, 60_000);

	afterAll(async () => {
		await chrome?.close();
		await new Promise((resolve) => {
			outside?.close(resolve);
		});
	});

	it("draws an agent's Mermaid diagram, shows a dot one as its source, never draws its outside image, and refuses one put in the page before it leaves the browser", async () => {
		if (chrome === undefined || outside === undefined) {
			throw new Error("No browser.");
		}

		// SAFETY: a server listening on a TCP port has an AddressInfo address.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a listening HTTP server's address, an AddressInfo; checking it would add a refusal.
		const elsewhere = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
		const image = `${elsewhere}/markdown-image.png`;

		// An agent sends an update through /mcp: markdown naming an outside image, a Mermaid diagram, and
		// a dot one.
		const agent = new Client({ name: "loopback-pages", version: "1.0.0" });
		await agent.connect(
			new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
				requestInit: { headers: { Authorization: `Bearer ${TOKENS.owner.agents}` } },
			}),
		);
		const title = "The policy, in a browser";

		const sent = await agent.callTool({
			name: "send_update",
			arguments: {
				title,
				project: "self-host",
				content: [
					{
						type: "markdown",
						text: `A picture from the outside:\n\n![a pelican on a bicycle](${image})`,
					},
					{
						type: "diagram",
						syntax: "mermaid",
						source: "flowchart LR\n  agent --> inbox --> person",
					},
					{ type: "diagram", syntax: "dot", source: DOT },
				],
			},
		});

		await agent.close();
		expect(sent.isError).toBeFalsy();

		// SAFETY: the API answers /snapshot with its open asks.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the snapshot, read as this shape; checking it would add a refusal.
		const snapshot = (await (
			await fetch(`${origin}/api/v1/snapshot`, {
				headers: { Authorization: `Bearer ${TOKENS.owner.inbox}` },
			})
		).json()) as {
			readonly open: ReadonlyArray<{
				readonly id: string;
				readonly owner: string;
				readonly prompt: { readonly title?: string };
			}>;
		};

		const update = snapshot.open.find((ask) => ask.prompt.title === title);

		if (update === undefined) {
			throw new Error(`The update isn't open: ${JSON.stringify(snapshot)}`);
		}

		// The person opens it with their inbox token, as the sign-in page keeps it.
		const tab = await chrome.tab();
		await tab.beforeEachLoad(
			"window.violations = []; document.addEventListener('securitypolicyviolation', (event) => window.violations.push({ directive: event.effectiveDirective, blocked: event.blockedURI }));",
		);
		await tab.goto(`${origin}/sign-in`);
		await tab.evaluate(
			`localStorage.setItem("loopback.token", ${JSON.stringify(TOKENS.owner.inbox)})`,
		);
		await tab.goto(
			`${origin}/w/default/asks/${update.id}?owner=${encodeURIComponent(update.owner)}`,
		);

		// What the page shows: the words of each drawing in a shadow root, which is where the inbox puts
		// a diagram it drew, and any outside image, once the browser has settled whether it loads.
		type Shown = {
			readonly drawn: ReadonlyArray<string>;
			readonly images: ReadonlyArray<{ readonly loaded: boolean }>;
			readonly settled: boolean;
			readonly violations: ReadonlyArray<{ readonly directive: string; readonly blocked: string }>;
		};

		const look = `(() => {
			const drawn = [...document.querySelectorAll("*")]
				.flatMap((element) => element.shadowRoot ? [...element.shadowRoot.querySelectorAll("svg text")] : [])
				.map((text) => text.textContent.trim());
			const found = [...document.images].filter((image) => image.src === ${JSON.stringify(image)});
			return {
				drawn,
				images: found.map((image) => ({ loaded: image.complete && image.naturalWidth > 0 })),
				settled: found.length > 0 && found.every((image) => image.complete),
				violations: window.violations,
			};
		})()`;

		const drawnBy = async () => {
			let now = await tab.evaluate<Shown>(look);

			for (let tries = 0; tries < 120 && now.drawn.length === 0; tries += 1) {
				// oxlint-disable-next-line no-await-in-loop -- a poll: the pause before the tab is looked at again, until the page has drawn.
				await new Promise((resolve) => {
					setTimeout(resolve, 250);
				});
				// oxlint-disable-next-line no-await-in-loop -- a poll: the tab is looked at again after each pause, until the page has drawn.
				now = await tab.evaluate<Shown>(look);
			}

			return now;
		};

		const drawn = await drawnBy();

		// The Mermaid diagram is drawn, and only it: the dot one draws nothing, and shows its source.
		expect(drawn.drawn.toSorted()).toEqual(["agent", "inbox", "person"]);
		expect(
			await tab.evaluate<boolean>(`document.body.innerText.includes(${JSON.stringify(DOT)})`),
		).toBe(true);
		// The inbox draws no outside image of an agent's: the markdown's is its alt text, which only the
		// image has (the paragraph above it says nothing of it), so nothing is asked of the outside
		// origin, and the policy has nothing to refuse yet.
		expect(drawn.images).toEqual([]);
		expect(
			await tab.evaluate<boolean>(`document.body.innerText.includes("a pelican on a bicycle")`),
		).toBe(true);
		expect(reached).toEqual([]);
		expect(drawn.violations).toEqual([]);

		// The policy is the second defence, for whatever the inbox might draw: an outside image put in
		// the page is refused before it leaves the browser, and the policy reports the one thing it
		// refused.
		await tab.evaluate(
			`(() => { const image = new Image(); image.src = ${JSON.stringify(image)}; document.body.append(image); })()`,
		);

		let shown = await tab.evaluate<Shown>(look);

		for (let tries = 0; tries < 120 && !shown.settled; tries += 1) {
			// oxlint-disable-next-line no-await-in-loop -- a poll: the pause before the tab is looked at again, until the browser has settled whether the image loads.
			await new Promise((resolve) => {
				setTimeout(resolve, 250);
			});
			// oxlint-disable-next-line no-await-in-loop -- a poll: the tab is looked at again after each pause, until the browser has settled whether the image loads.
			shown = await tab.evaluate<Shown>(look);
		}

		// Nothing left the browser for the outside origin, and the image shows as one that didn't load.
		expect(reached).toEqual([]);
		expect(shown.images).toEqual([{ loaded: false }]);
		// The one thing the policy refused: no script or style of the inbox's own.
		expect(shown.violations).toEqual([{ directive: "img-src", blocked: image }]);
	}, 60_000);
});
