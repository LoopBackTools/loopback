import { describe, expect, it } from "vitest";
import {
	AUTH_MAX_AGE_SECONDS_REFUSED,
	JWT_NEEDS_INBOX,
	TOKEN_MAX_SECONDS_REFUSED,
} from "../src/settings.ts";
import {
	allPages,
	changes,
	checkDeployed,
	filesBucketOf,
	latestVersionId,
	namespacesPage,
	observedFrom,
	parseArguments,
	planDeploy,
	planLine,
	holdersOf,
	secretsOf,
	settingsRefusal,
	UnreadableError,
	USAGE,
	versionOf,
} from "./deploy-plan.ts";
import type { Observed } from "./deploy-plan.ts";

/**
 * One deploy is one `cf deploy` of the one Worker. The planner decides from what the account holds
 * whether it goes ahead, and with which bucket, or refuses and says why; these are its cases.
 */

const TOKENS = JSON.stringify({
	owner: {
		inbox: "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c",
		agents: "3c2d1e0f5a4b69788796a5b4c3d2e1f00f1e2d3c4b",
	},
});

/** An account holding nothing of this deployment. */
const nothing: Observed = {
	exists: false,
	holdsSpace: false,
	holdsPerson: false,
	secrets: [],
	settings: {},
};

/** An install: the Worker holds the spaces, each person's store and the bucket, with its tokens. */
const installed: Observed = {
	exists: true,
	holdsSpace: true,
	holdsPerson: true,
	filesBucket: "loopback-files",
	secrets: ["LOOPBACK_TOKENS"],
	settings: { LOOPBACK_PLAN: "free" },
};

describe("a deploy's plan", () => {
	it("installs fresh with the tokens given, binding no bucket so the deploy provisions its own", () => {
		expect(planDeploy(nothing, { tokens: TOKENS })).toEqual({ kind: "deploy" });
	});

	it("deploys an install again, keeping its bucket, with no secrets file", () => {
		expect(planDeploy(installed, {})).toEqual({ kind: "deploy", filesBucket: "loopback-files" });
	});

	it("keeps the bucket when new tokens are given", () => {
		expect(planDeploy(installed, { tokens: TOKENS })).toEqual({
			kind: "deploy",
			filesBucket: "loopback-files",
		});
	});

	it("refuses a Worker that exists but holds no Space, which no deploy leaves", () => {
		expect(planDeploy({ ...installed, holdsSpace: false }, {})).toEqual({
			kind: "refuse",
			reason: expect.stringMatching(/loopback exists but holds no Space/),
		});
	});

	it("refuses an install whose spaces bind no bucket, rather than leave their images behind", () => {
		const { filesBucket: _, ...bucketless } = installed;
		expect(planDeploy(bucketless, {})).toEqual({
			kind: "refuse",
			reason: expect.stringMatching(/loopback holds the spaces but binds no FILES bucket/),
		});
	});

	it("names the Worker it reports by the deployment's name", () => {
		expect(planDeploy({ ...installed, holdsSpace: false }, { name: "trial" })).toMatchObject({
			kind: "refuse",
			reason: expect.stringMatching(/^trial exists but holds no Space/),
		});
	});
});

describe("a deploy's tokens", () => {
	it("refuses when the Worker has none and none are given, as the gate would", () => {
		const refused = planDeploy(nothing, {});
		expect(refused.kind).toBe("refuse");
		expect("reason" in refused && refused.reason).toMatch(/^LOOPBACK_TOKENS is not set\./);
	});

	it("says to give them to the deploy, never to a bare `cf deploy`", () => {
		const refused = planDeploy(nothing, {});
		expect("reason" in refused && refused.reason).toContain(
			"pnpm run deploy --secrets-file <file>",
		);
		expect("reason" in refused && refused.reason).not.toMatch(/`cf deploy/);
	});

	it("plans a dry run of a fresh install that has none, so it can show what the deploy would do", () => {
		expect(planDeploy(nothing, { dryRun: true })).toEqual({ kind: "deploy" });
	});

	it("refuses tokens the gate would refuse, naming the person and never the token", () => {
		const shared = "5a4b3c2d1e0f5a4b3c2d1e0f5a4b3c2d1e0f";

		const refused = planDeploy(nothing, {
			tokens: JSON.stringify({
				ada: { inbox: shared, agents: "0e1f2a3b4c5d6e7f8091a2b3c4d5e6f70819" },
				owner: { inbox: "7f6e5d4c3b2a19087f6e5d4c3b2a19087f6e", agents: shared },
			}),
		});

		expect(refused).toMatchObject({ kind: "refuse" });
		const reason = "reason" in refused ? refused.reason : "";
		expect(reason).toMatch(
			/the inbox token for "ada" and the agents token for "owner" are the same/,
		);
		expect(reason).not.toContain(shared);
	});

	it("refuses a person's name with a space at either end, naming no token", () => {
		const inbox = "5a4b3c2d1e0f5a4b3c2d1e0f5a4b3c2d1e0f";
		const agents = "0e1f2a3b4c5d6e7f8091a2b3c4d5e6f70819";

		for (const name of [" ada", "ada "]) {
			const refused = planDeploy(nothing, {
				tokens: JSON.stringify({ [name]: { inbox, agents } }),
			});

			expect(refused).toMatchObject({ kind: "refuse" });
			const reason = "reason" in refused ? refused.reason : "";
			expect(reason).not.toContain(inbox);
			expect(reason).not.toContain(agents);
		}
	});

	it("refuses a single token for a person, as the gate would", () => {
		const one = "5a4b3c2d1e0f5a4b3c2d1e0f5a4b3c2d1e0f";
		const refused = planDeploy(nothing, { tokens: JSON.stringify({ owner: one }) });
		expect(refused).toMatchObject({ kind: "refuse" });
		const reason = "reason" in refused ? refused.reason : "";
		expect(reason).toMatch(/^LOOPBACK_TOKENS gives "owner" something other than their two tokens/);
		expect(reason).not.toContain(one);
	});
});

describe("a JWT-gated deploy", () => {
	const jwt = {
		LOOPBACK_JWKS_URL: "https://login.example.com/.well-known/jwks.json",
		LOOPBACK_JWT_ISSUER: "https://login.example.com",
		LOOPBACK_JWT_AUDIENCE: "https://loopback.example.com/mcp",
		LOOPBACK_SPACE_CLAIM: "org_id",
	};

	/** The inbox a login's people use: the deployment's own front end, at an origin of its own. */
	const inbox = "https://inbox.example.com";

	it("needs no tokens", () => {
		expect(planDeploy(nothing, { jwt, inbox })).toEqual({ kind: "deploy" });
	});

	it("refuses settings with no inbox of its own, since the inbox it would serve signs in with a token", () => {
		expect(planDeploy(nothing, { jwt })).toEqual({ kind: "refuse", reason: JWT_NEEDS_INBOX });
		expect(JWT_NEEDS_INBOX).toMatch(/^LOOPBACK_INBOX_URL is not set/);
	});

	it("refuses settings it can't deploy before the account is read", () => {
		expect(settingsRefusal({ jwt })).toBe(JWT_NEEDS_INBOX);
		expect(settingsRefusal({ jwt, inbox })).toBeUndefined();
	});

	it.each(["0", "-5", "abc", "Infinity", "NaN", "  "])(
		"refuses LOOPBACK_TOKEN_MAX_SECONDS %j, as the gate would, before the account is read",
		(value) => {
			const given = { jwt: { ...jwt, LOOPBACK_TOKEN_MAX_SECONDS: value }, inbox };
			expect(settingsRefusal(given)).toBe(TOKEN_MAX_SECONDS_REFUSED);
			expect(planDeploy(nothing, given)).toEqual({
				kind: "refuse",
				reason: TOKEN_MAX_SECONDS_REFUSED,
			});
		},
	);

	it("takes LOOPBACK_TOKEN_MAX_SECONDS set to a positive number or to nothing", () => {
		for (const value of ["300", "1.5", ""]) {
			expect(
				settingsRefusal({ jwt: { ...jwt, LOOPBACK_TOKEN_MAX_SECONDS: value }, inbox }),
			).toBeUndefined();
		}
	});

	it.each(["0", "-1", "abc", "Infinity", "NaN", "  "])(
		"refuses LOOPBACK_AUTH_MAX_AGE_SECONDS %j, as the gate would, before the account is read",
		(value) => {
			const given = { jwt: { ...jwt, LOOPBACK_AUTH_MAX_AGE_SECONDS: value }, inbox };
			expect(settingsRefusal(given)).toBe(AUTH_MAX_AGE_SECONDS_REFUSED);
			expect(planDeploy(nothing, given)).toEqual({
				kind: "refuse",
				reason: AUTH_MAX_AGE_SECONDS_REFUSED,
			});
		},
	);

	it("takes LOOPBACK_AUTH_MAX_AGE_SECONDS set to a positive number or to nothing", () => {
		for (const value of ["86400", "1.5", ""]) {
			expect(
				settingsRefusal({ jwt: { ...jwt, LOOPBACK_AUTH_MAX_AGE_SECONDS: value }, inbox }),
			).toBeUndefined();
		}
	});

	it("names a setting the gate would need, as the gate would", () => {
		const { LOOPBACK_JWT_ISSUER: _, ...incomplete } = jwt;
		expect(planDeploy(nothing, { jwt: incomplete, inbox })).toEqual({
			kind: "refuse",
			reason: "LOOPBACK_JWT_ISSUER is not set; a JWT-gated deployment needs it.",
		});
	});

	it("refuses tokens beside it, as the gate would", () => {
		const refused = planDeploy(nothing, { jwt, inbox, tokens: TOKENS });
		expect(refused).toMatchObject({ kind: "refuse" });
		expect("reason" in refused && refused.reason).toMatch(
			/^Both LOOPBACK_TOKENS and LOOPBACK_JWKS_URL are set\./,
		);
	});

	it("refuses when the Worker still has LOOPBACK_TOKENS, saying how to delete it", () => {
		const refused = planDeploy(installed, { jwt, inbox });
		expect("reason" in refused && refused.reason).toMatch(
			/^Both LOOPBACK_TOKENS and LOOPBACK_JWKS_URL are set\..*cf workers secrets delete LOOPBACK_TOKENS --worker loopback/s,
		);
	});
});

describe("the account, as `cf` prints it", () => {
	// Measured (the vault's Cloudflare tooling note, cf 1.0.0-beta.24 on GingerBelle, 2026-11-11):
	// `workers versions get` prints bindings, annotations and exports at the top level, and a FILES
	// R2 binding is { name, type: "r2_bucket", bucket_name }. Carried from the old `observe`, never
	// recorded again: a namespace's `class` and `script`, the deployments list's `deployments` with
	// each one's `versions[].version_id`, and the secrets list's `name`. Unmeasured: that
	// `--page`/`--per-page` paging ends with an empty array, and a record's `id`. Unmeasured: that a
	// plain-text binding carries its value as `text`, as the API's bindings do; one without it is read
	// as bound, with its value unknown.
	const version = {
		id: "9294caec-ef88-404c-a6f0-9853a08094a7",
		annotations: { "workers/triggered_by": "upload" },
		exports: [{ name: "Space", type: "durable_object", storage: "sqlite" }],
		bindings: [
			{ name: "CF_VERSION_METADATA", type: "version_metadata" },
			{ name: "FILES", type: "r2_bucket", bucket_name: "loopback-rehearsal-files" },
			{ name: "LOOPBACK_PLAN", type: "plain_text", text: "free" },
			{ name: "LOOPBACK_INBOX_URL", type: "plain_text" },
			{ name: "LOOPBACK_TOKENS", type: "secret_text" },
		],
	};

	const page1 = [
		{ id: "a1", name: "other-Space", class: "Space", script: "someone-else" },
		{ id: "a2", name: "loopback-Space", class: "Space", script: "loopback" },
		{ id: "a3", name: "loopback-Room", class: "Room", script: "loopback" },
		{ id: "a4", name: "loopback-Person", class: "Person", script: "loopback" },
	];

	const page2 = [{ id: "b1", name: "trial-Space", class: "Space", script: "trial" }];

	it("names the bucket a version binds as FILES, and none for a version without it", () => {
		expect(filesBucketOf(version)).toBe("loopback-rehearsal-files");
		expect(filesBucketOf({ ...version, bindings: version.bindings.slice(0, 1) })).toBeUndefined();
		expect(filesBucketOf({ ...version, bindings: [{ name: "FILES", type: "kv_namespace" }] })).toBe(
			undefined,
		);
		expect(filesBucketOf(undefined)).toBeUndefined();
	});

	it("names the Workers holding a namespace of a class, and only for that class", () => {
		expect(holdersOf([...page1, ...page2], "Space")).toEqual(
			new Set(["someone-else", "loopback", "trial"]),
		);
		expect(holdersOf([...page1, ...page2], "Person")).toEqual(new Set(["loopback"]));
		expect(holdersOf([{ class: "Room", script: "loopback" }], "Space")).toEqual(new Set());
	});

	it("reads the Worker, its bucket and its secrets, and whether it holds the spaces and each person's store", () => {
		expect(
			observedFrom("loopback", {
				namespaces: [...page1, ...page2],
				version,
				secrets: [{ name: "LOOPBACK_TOKENS", type: "secret_text" }, { type: "odd" }],
			}),
		).toEqual({
			exists: true,
			holdsSpace: true,
			holdsPerson: true,
			filesBucket: "loopback-rehearsal-files",
			secrets: ["LOOPBACK_TOKENS"],
			settings: { LOOPBACK_PLAN: "free", LOOPBACK_INBOX_URL: undefined },
		});
	});

	it("reads a Worker that doesn't exist as holding nothing", () => {
		expect(
			observedFrom("loopback", { namespaces: page1.slice(0, 1), version: undefined, secrets: [] }),
		).toEqual({
			exists: false,
			holdsSpace: false,
			holdsPerson: false,
			secrets: [],
			settings: {},
		});
	});

	it("reads every page of a list until one is empty, and no further", () => {
		const asked: Array<number> = [];
		const pages = [page1, page2, []];

		const all = allPages((page) => {
			asked.push(page);

			return pages[page - 1] ?? [{ never: true }];
		});

		expect(all).toEqual([...page1, ...page2]);
		expect(asked).toEqual([1, 2, 3]);
	});

	it("stops when a page repeats a record already seen, rather than loop", () => {
		expect(() => allPages(() => page1)).toThrow(UnreadableError);
	});
});

const deployment = <Versions>(versions: Versions) => ({
	deployments: [
		{
			id: "old",
			created_on: "2026-11-01T00:00:00Z",
			versions: [{ version_id: "v0", percentage: 100 }],
		},
		{ id: "new", created_on: "2026-11-10T00:00:00Z", versions },
	],
});

describe("an account read that can't be trusted stops the deploy", () => {
	it("refuses a namespaces page that isn't an array, as an envelope that changed would be", () => {
		expect(() => namespacesPage({ data: [] })).toThrow(UnreadableError);
		expect(() => namespacesPage(undefined)).toThrow(UnreadableError);
		expect(namespacesPage([])).toEqual([]);
	});

	it("refuses a secrets list that isn't an array", () => {
		expect(() => secretsOf({ data: [{ name: "LOOPBACK_TOKENS" }] })).toThrow(UnreadableError);
		expect(secretsOf([{ name: "LOOPBACK_TOKENS" }])).toEqual([{ name: "LOOPBACK_TOKENS" }]);
	});

	it("takes the latest deployment's one version, sent all the traffic", () => {
		expect(latestVersionId(deployment([{ version_id: "v1", percentage: 100 }]))).toBe("v1");
	});

	it("refuses a deployments result without a deployments array, or an empty one", () => {
		expect(() => latestVersionId({ data: [] })).toThrow(UnreadableError);
		expect(() => latestVersionId({ deployments: [] })).toThrow(UnreadableError);
	});

	it("refuses a latest deployment that gives no version_id", () => {
		expect(() => latestVersionId(deployment([{ percentage: 100 }]))).toThrow(UnreadableError);
		expect(() => latestVersionId(deployment([]))).toThrow(UnreadableError);
	});

	it("refuses a deployment without a string created_on, rather than let a tie pick one", () => {
		const { created_on: _, ...undated } = {
			id: "x",
			created_on: "",
			versions: [{ version_id: "v1", percentage: 100 }],
		};

		expect(() => latestVersionId({ deployments: [undated] })).toThrow(UnreadableError);
		expect(() =>
			latestVersionId({
				deployments: [
					{ created_on: "2026-11-01T00:00:00Z", versions: [{ version_id: "v0" }] },
					{ created_on: 5, versions: [{ version_id: "v1" }] },
				],
			}),
		).toThrow(/created_on/);
	});

	it("refuses a split deployment: more than one version, or one below 100%", () => {
		expect(() =>
			latestVersionId(
				deployment([
					{ version_id: "v1", percentage: 50 },
					{ version_id: "v2", percentage: 50 },
				]),
			),
		).toThrow(/split/);
		expect(() => latestVersionId(deployment([{ version_id: "v1", percentage: 90 }]))).toThrow(
			/split/,
		);
	});

	it("refuses a version without a bindings array", () => {
		expect(() => versionOf({ id: "v1", annotations: {} })).toThrow(UnreadableError);
		expect(() => versionOf({ result: { bindings: [] } })).toThrow(UnreadableError);
		expect(() => versionOf(undefined)).toThrow(UnreadableError);
		expect(versionOf({ bindings: [] })).toEqual({ bindings: [] });
	});
});

describe("the account after a deploy", () => {
	it("holds the spaces and binds the bucket the deploy kept", () => {
		expect(checkDeployed(installed, "loopback-files", "tokens")).toBeUndefined();
		expect(checkDeployed(installed, undefined, "tokens")).toBeUndefined();
	});

	it("is wrong on a fresh install that binds no FILES bucket", () => {
		const { filesBucket: _, ...none } = installed;
		expect(checkDeployed(none, undefined, "tokens")).toMatch(/binds no FILES bucket/);
	});

	it("is wrong when the Worker holds no Space", () => {
		expect(checkDeployed({ ...installed, holdsSpace: false }, "loopback-files", "tokens")).toMatch(
			/doesn't hold the spaces/,
		);
	});

	it("is wrong when the Worker holds no Person, each person's store, which every ask now goes to", () => {
		expect(checkDeployed({ ...installed, holdsPerson: false }, "loopback-files", "tokens")).toBe(
			"the Worker doesn't hold each person's store (Person)",
		);
		expect(checkDeployed({ ...installed, holdsPerson: false }, "loopback-files", "jwt")).toBe(
			"the Worker doesn't hold each person's store (Person)",
		);
	});

	it("is wrong when the version binds another bucket, or none, than the one kept", () => {
		expect(
			checkDeployed({ ...installed, filesBucket: "fresh" }, "loopback-files", "tokens"),
		).toMatch(/binds fresh.*loopback-files/);
		const { filesBucket: _, ...none } = installed;
		expect(checkDeployed(none, "loopback-files", "tokens")).toMatch(/binds no FILES bucket/);
	});

	it("is wrong when a Worker behind tokens has lost LOOPBACK_TOKENS, which a deploy with no secrets file keeps", () => {
		expect(checkDeployed({ ...installed, secrets: [] }, "loopback-files", "tokens")).toMatch(
			/has no LOOPBACK_TOKENS/,
		);
	});

	it("is wrong when a Worker behind a login doesn't bind the JWT settings, or still has tokens", () => {
		const behindLogin: Observed = {
			...installed,
			secrets: [],
			settings: {
				LOOPBACK_PLAN: "free",
				LOOPBACK_JWKS_URL: "https://login.example.com/.well-known/jwks.json",
				LOOPBACK_JWT_ISSUER: "https://login.example.com",
				LOOPBACK_JWT_AUDIENCE: "https://loopback.example.com/mcp",
				LOOPBACK_SPACE_CLAIM: "org_id",
			},
		};

		expect(checkDeployed(behindLogin, "loopback-files", "jwt")).toBeUndefined();
		const { LOOPBACK_SPACE_CLAIM: _, ...noClaim } = behindLogin.settings;
		expect(checkDeployed({ ...behindLogin, settings: noClaim }, "loopback-files", "jwt")).toMatch(
			/binds no LOOPBACK_SPACE_CLAIM/,
		);
		expect(
			checkDeployed({ ...behindLogin, secrets: ["LOOPBACK_TOKENS"] }, "loopback-files", "jwt"),
		).toMatch(/still has LOOPBACK_TOKENS/);
	});
});

const refused = (argv: ReadonlyArray<string>) => {
	const parsed = parseArguments(argv);

	return "refused" in parsed ? parsed.refused : undefined;
};

describe("a deploy's arguments", () => {
	it("takes none, --dry-run, and a secrets file as --secrets-file <file> or --secrets-file=<file>", () => {
		expect(parseArguments([])).toEqual({ dryRun: false });
		expect(parseArguments(["--dry-run"])).toEqual({ dryRun: true });
		expect(parseArguments(["--secrets-file", "~/loopback.secrets"])).toEqual({
			dryRun: false,
			secretsFile: "~/loopback.secrets",
		});
		expect(parseArguments(["--secrets-file=~/loopback.secrets", "--dry-run"])).toEqual({
			dryRun: true,
			secretsFile: "~/loopback.secrets",
		});
	});

	it("refuses an argument it doesn't know, with the usage, rather than deploy for real", () => {
		expect(refused(["--dryrun"])).toBe(`Unknown argument "--dryrun".\n${USAGE}`);
		expect(refused(["--dry-run", "loopback"])).toBe(`Unknown argument "loopback".\n${USAGE}`);
		expect(refused(["--"])).toBe(`Unknown argument "--".\n${USAGE}`);
	});

	it("refuses --mode, saying the CPU check is deployed with cf itself", () => {
		expect(refused(["--mode", "cpu-check"])).toBe(
			`Unknown argument "--mode". The CPU check's copy is deployed with \`pnpm exec cf deploy --mode cpu-check\` (README, "Free or Paid").\n${USAGE}`,
		);
		expect(refused(["--mode=cpu-check"])).toMatch(
			/^Unknown argument "--mode=cpu-check"\. The CPU check/,
		);
	});

	it("refuses a --secrets-file with no file, or given twice", () => {
		for (const argv of [["--secrets-file"], ["--secrets-file", "--dry-run"], ["--secrets-file="]]) {
			expect(refused(argv)).toBe(`--secrets-file needs a file.\n${USAGE}`);
		}

		expect(refused(["--secrets-file", "a", "--secrets-file=b"])).toBe(
			`--secrets-file is given twice.\n${USAGE}`,
		);
	});
});

describe("the plan a deploy prints", () => {
	it("says which bucket it keeps or provisions, and where the tokens come from", () => {
		expect(
			planLine("loopback", "abc123", "loopback-files", {
				from: "file",
				file: "/home/ada/loopback.secrets",
			}),
		).toBe(
			"The plan: deploy loopback to account abc123, keeping the bucket loopback-files, uploading tokens from /home/ada/loopback.secrets.",
		);
		expect(planLine("loopback", "abc123", "loopback-files", { from: "worker" })).toBe(
			"The plan: deploy loopback to account abc123, keeping the bucket loopback-files, keeping the Worker's tokens.",
		);
		expect(
			planLine("trial", "abc123", undefined, { from: "file", file: "/home/ada/trial.secrets" }),
		).toBe(
			"The plan: deploy trial to account abc123, provisioning its bucket, uploading tokens from /home/ada/trial.secrets.",
		);
	});

	it("says when the environment's LOOPBACK_TOKENS wins over the file's, and when the file holds none", () => {
		expect(
			planLine("loopback", "abc123", "loopback-files", { from: "environment", file: "/s" }),
		).toMatch(/, uploading tokens from LOOPBACK_TOKENS in the environment, over \/s's\.$/);
		expect(
			planLine("loopback", "abc123", "loopback-files", { from: "worker", file: "/s" }),
		).toMatch(/, keeping the Worker's tokens, as \/s holds no LOOPBACK_TOKENS\.$/);
	});

	it("says a dry run with no tokens anywhere that the real deploy needs them", () => {
		expect(planLine("trial", "abc123", undefined, { from: "none" })).toBe(
			"The plan: deploy trial to account abc123, provisioning its bucket, with no tokens yet: the real deploy needs them in a secrets file (`pnpm run deploy --secrets-file <file>`).",
		);
	});

	it("says a Worker behind a login has no tokens", () => {
		expect(planLine("loopback", "abc123", "loopback-files", { from: "login" })).toMatch(
			/, behind the login LOOPBACK_JWKS_URL names, with no tokens\.$/,
		);
	});
});

describe("what a deploy changes from the current version", () => {
	const kept = { plan: "free", filesBucket: "loopback-files" } as const;

	it("is nothing when the plan, the inbox and the bucket stay as they are", () => {
		expect(changes(installed, kept)).toEqual([]);
	});

	it("names LOOPBACK_PLAN changing, as from paid to free when LOOPBACK_PLAN was left unset", () => {
		expect(changes({ ...installed, settings: { LOOPBACK_PLAN: "paid" } }, kept)).toEqual([
			'LOOPBACK_PLAN: "paid" → "free"',
		]);
		expect(changes({ ...installed, settings: {} }, { ...kept, plan: "paid" })).toEqual([
			'LOOPBACK_PLAN: unset → "paid"',
		]);
		expect(changes({ ...installed, settings: { LOOPBACK_PLAN: undefined } }, kept)).toEqual([
			"LOOPBACK_PLAN: → \"free\" (the current version's value wasn't printed)",
		]);
	});

	it("names the inbox's assets disappearing, appearing, or moving to another origin", () => {
		expect(changes(installed, { ...kept, inbox: "https://inbox.example" })).toEqual([
			"Assets: our inbox stops being served here; the Worker serves the API alone, linking to https://inbox.example",
		]);

		const apiAlone: Observed = {
			...installed,
			settings: { LOOPBACK_PLAN: "free", LOOPBACK_INBOX_URL: "https://inbox.example" },
		};

		expect(changes(apiAlone, kept)).toEqual([
			"Assets: our inbox is served here again, where the Worker served the API alone, linking to https://inbox.example",
		]);
		expect(changes(apiAlone, { ...kept, inbox: "https://other.example" })).toEqual([
			'LOOPBACK_INBOX_URL: "https://inbox.example" → "https://other.example"',
		]);
		expect(changes(apiAlone, { ...kept, inbox: "https://inbox.example" })).toEqual([]);
	});

	it("names FILES changing", () => {
		expect(changes(installed, { plan: "free", filesBucket: "other-files" })).toEqual([
			"FILES: loopback-files → other-files",
		]);
		const { filesBucket: _, ...bucketless } = installed;
		expect(changes(bucketless, { plan: "free" })).toEqual([
			"FILES: none → a new bucket, provisioned by the deploy",
		]);
		expect(changes(installed, { plan: "free" })).toEqual([
			"FILES: loopback-files → a new bucket, provisioned by the deploy",
		]);
	});

	it("is nothing to compare for a Worker that doesn't exist yet", () => {
		expect(changes(nothing, { plan: "free" })).toEqual([]);
	});
});
