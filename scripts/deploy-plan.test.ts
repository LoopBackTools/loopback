import { describe, expect, it } from "vitest";
import {
	allPages,
	checkDeployed,
	filesBucketOf,
	latestVersionId,
	namespacesPage,
	type Observed,
	observedFrom,
	planDeploy,
	secretsOf,
	spaceHolders,
	Unreadable,
	versionOf,
} from "./deploy-plan.ts";

/**
 * One deploy is one `cf deploy` of the one Worker. The planner decides from what the account holds
 * whether it goes ahead, and with which bucket, or refuses and says why; these are its cases.
 */

const TOKENS = JSON.stringify({ owner: "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c" });

/** An account holding nothing of this deployment. */
const nothing: Observed = { exists: false, holdsSpace: false, coreHoldsSpace: false, secrets: [] };

/** An install of 0.7 or later: the Worker holds the spaces and the bucket, with its tokens. */
const installed: Observed = {
	exists: true,
	holdsSpace: true,
	coreHoldsSpace: false,
	filesBucket: "loopback-files",
	secrets: ["LOOPBACK_TOKENS"],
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

	it("upgrades a live 0.7 install: its LOOPBACK_TOKEN is replaced by the tokens given, keeping its bucket", () => {
		expect(planDeploy({ ...installed, secrets: ["LOOPBACK_TOKEN"] }, { tokens: TOKENS })).toEqual({
			kind: "deploy",
			filesBucket: "loopback-files",
		});
	});

	it("refuses a Worker that exists but holds no Space, which no deploy of this shape leaves", () => {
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

	it("refuses the unreleased two-Worker shape, naming the move to make", () => {
		const twoWorker: Observed = { ...nothing, coreHoldsSpace: true, secrets: ["LOOPBACK_TOKENS"] };
		expect(planDeploy(twoWorker, { tokens: TOKENS })).toEqual({
			kind: "refuse",
			reason:
				"This install runs the unreleased two-Worker shape: move Space from loopback-core into loopback first (see docs).",
		});
	});

	it("names the Workers it reports by the deployment's name", () => {
		const twoWorker: Observed = { ...nothing, coreHoldsSpace: true };
		expect(planDeploy(twoWorker, { tokens: TOKENS, name: "trial" })).toMatchObject({
			kind: "refuse",
			reason: expect.stringContaining("move Space from trial-core into trial first"),
		});
	});
});

describe("a deploy's tokens", () => {
	it("refuses when the Worker has none and none are given, as the gate would", () => {
		const refused = planDeploy(nothing, {});
		expect(refused.kind).toBe("refuse");
		expect("reason" in refused && refused.reason).toMatch(/^LOOPBACK_TOKENS is not set\./);
	});

	it("says how to move from LOOPBACK_TOKEN, as the gate would", () => {
		expect(planDeploy({ ...installed, secrets: ["LOOPBACK_TOKEN"] }, {})).toEqual({
			kind: "refuse",
			reason:
				'LOOPBACK_TOKEN is replaced by LOOPBACK_TOKENS: put your token in it as {"owner": "<token>"} and deploy again.',
		});
	});

	it("refuses tokens the gate would refuse, naming the person and never the token", () => {
		const shared = "5a4b3c2d1e0f5a4b3c2d1e0f5a4b3c2d1e0f";
		const refused = planDeploy(nothing, { tokens: JSON.stringify({ ada: shared, owner: shared }) });
		expect(refused).toMatchObject({ kind: "refuse" });
		const reason = "reason" in refused ? refused.reason : "";
		expect(reason).toMatch(/"ada" and "owner" have the same token/);
		expect(reason).not.toContain(shared);
	});
});

describe("a JWT-gated deploy", () => {
	const jwt = {
		LOOPBACK_JWKS_URL: "https://login.example.com/.well-known/jwks.json",
		LOOPBACK_JWT_ISSUER: "https://login.example.com",
		LOOPBACK_JWT_AUDIENCE: "https://loopback.example.com/mcp",
		LOOPBACK_SPACE_CLAIM: "org_id",
	};

	it("needs no tokens", () => {
		expect(planDeploy(nothing, { jwt })).toEqual({ kind: "deploy" });
	});

	it("names a setting the gate would need, as the gate would", () => {
		const { LOOPBACK_JWT_ISSUER: _, ...incomplete } = jwt;
		expect(planDeploy(nothing, { jwt: incomplete })).toEqual({
			kind: "refuse",
			reason: "LOOPBACK_JWT_ISSUER is not set; a JWT-gated deployment needs it.",
		});
	});

	it("refuses tokens beside it, as the gate would", () => {
		const refused = planDeploy(nothing, { jwt, tokens: TOKENS });
		expect(refused).toMatchObject({ kind: "refuse" });
		expect("reason" in refused && refused.reason).toMatch(
			/^Both LOOPBACK_TOKENS and LOOPBACK_JWKS_URL are set\./,
		);
	});

	it("refuses when the Worker still has LOOPBACK_TOKENS, saying how to delete it", () => {
		const refused = planDeploy(installed, { jwt });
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
	// `--page`/`--per-page` paging ends with an empty array, and a record's `id`.
	const version = {
		id: "9294caec-ef88-404c-a6f0-9853a08094a7",
		annotations: { "workers/triggered_by": "upload" },
		exports: [{ name: "Space", type: "durable_object", storage: "sqlite" }],
		bindings: [
			{ name: "CF_VERSION_METADATA", type: "version_metadata" },
			{ name: "FILES", type: "r2_bucket", bucket_name: "loopback-rehearsal-files" },
			{ name: "LOOPBACK_PLAN", type: "plain_text" },
			{ name: "LOOPBACK_TOKENS", type: "secret_text" },
		],
	};
	const page1 = [
		{ id: "a1", name: "other-Space", class: "Space", script: "someone-else" },
		{ id: "a2", name: "loopback-Space", class: "Space", script: "loopback" },
		{ id: "a3", name: "loopback-Room", class: "Room", script: "loopback" },
	];
	const page2 = [
		{ id: "b1", name: "loopback-core-Space", class: "Space", script: "loopback-core" },
	];

	it("names the bucket a version binds as FILES, and none for a version without it", () => {
		expect(filesBucketOf(version)).toBe("loopback-rehearsal-files");
		expect(filesBucketOf({ ...version, bindings: version.bindings.slice(0, 1) })).toBeUndefined();
		expect(filesBucketOf({ ...version, bindings: [{ name: "FILES", type: "kv_namespace" }] })).toBe(
			undefined,
		);
		expect(filesBucketOf(undefined)).toBeUndefined();
	});

	it("names the Workers holding a Space namespace, and only for that class", () => {
		expect(spaceHolders([...page1, ...page2])).toEqual(
			new Set(["someone-else", "loopback", "loopback-core"]),
		);
		expect(spaceHolders([{ class: "Room", script: "loopback" }])).toEqual(new Set());
	});

	it("reads the Worker, its bucket and its secrets, and whether a -core Worker holds Space", () => {
		expect(
			observedFrom("loopback", {
				namespaces: [...page1, ...page2],
				version,
				secrets: [{ name: "LOOPBACK_TOKENS", type: "secret_text" }, { type: "odd" }],
			}),
		).toEqual({
			exists: true,
			holdsSpace: true,
			coreHoldsSpace: true,
			filesBucket: "loopback-rehearsal-files",
			secrets: ["LOOPBACK_TOKENS"],
		});
	});

	it("reads a Worker that doesn't exist as holding nothing", () => {
		expect(
			observedFrom("loopback", { namespaces: page1.slice(0, 1), version: undefined, secrets: [] }),
		).toEqual({
			exists: false,
			holdsSpace: false,
			coreHoldsSpace: false,
			secrets: [],
		});
	});

	it("reads every page of a list until one is empty, and no further", () => {
		const asked: number[] = [];
		const pages = [page1, page2, []];
		const all = allPages((page) => {
			asked.push(page);
			return pages[page - 1] ?? [{ never: true }];
		});
		expect(all).toEqual([...page1, ...page2]);
		expect(asked).toEqual([1, 2, 3]);
	});

	it("stops when a page repeats a record already seen, rather than loop", () => {
		expect(() => allPages(() => page1)).toThrow(Unreadable);
	});
});

describe("an account read that can't be trusted stops the deploy", () => {
	it("refuses a namespaces page that isn't an array, as an envelope that changed would be", () => {
		expect(() => namespacesPage({ data: [] })).toThrow(Unreadable);
		expect(() => namespacesPage(undefined)).toThrow(Unreadable);
		expect(namespacesPage([])).toEqual([]);
	});

	it("refuses a secrets list that isn't an array", () => {
		expect(() => secretsOf({ data: [{ name: "LOOPBACK_TOKENS" }] })).toThrow(Unreadable);
		expect(secretsOf([{ name: "LOOPBACK_TOKENS" }])).toEqual([{ name: "LOOPBACK_TOKENS" }]);
	});

	const deployment = (versions: unknown) => ({
		deployments: [
			{
				id: "old",
				created_on: "2026-11-01T00:00:00Z",
				versions: [{ version_id: "v0", percentage: 100 }],
			},
			{ id: "new", created_on: "2026-11-10T00:00:00Z", versions },
		],
	});

	it("takes the latest deployment's one version, sent all the traffic", () => {
		expect(latestVersionId(deployment([{ version_id: "v1", percentage: 100 }]))).toBe("v1");
	});

	it("refuses a deployments result without a deployments array, or an empty one", () => {
		expect(() => latestVersionId({ data: [] })).toThrow(Unreadable);
		expect(() => latestVersionId({ deployments: [] })).toThrow(Unreadable);
	});

	it("refuses a latest deployment that gives no version_id", () => {
		expect(() => latestVersionId(deployment([{ percentage: 100 }]))).toThrow(Unreadable);
		expect(() => latestVersionId(deployment([]))).toThrow(Unreadable);
	});

	it("refuses a deployment without a string created_on, rather than let a tie pick one", () => {
		const { created_on: _, ...undated } = {
			id: "x",
			created_on: "",
			versions: [{ version_id: "v1", percentage: 100 }],
		};
		expect(() => latestVersionId({ deployments: [undated] })).toThrow(Unreadable);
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
		expect(() => versionOf({ id: "v1", annotations: {} })).toThrow(Unreadable);
		expect(() => versionOf({ result: { bindings: [] } })).toThrow(Unreadable);
		expect(() => versionOf(undefined)).toThrow(Unreadable);
		expect(versionOf({ bindings: [] })).toEqual({ bindings: [] });
	});
});

describe("the account after a deploy", () => {
	it("holds the spaces and binds the bucket the deploy kept", () => {
		expect(checkDeployed(installed, "loopback-files")).toBeUndefined();
		expect(checkDeployed(installed, undefined)).toBeUndefined();
	});

	it("is wrong on a fresh install that binds no FILES bucket", () => {
		const { filesBucket: _, ...none } = installed;
		expect(checkDeployed(none, undefined)).toMatch(/binds no FILES bucket/);
	});

	it("is wrong when the Worker holds no Space", () => {
		expect(checkDeployed({ ...installed, holdsSpace: false }, "loopback-files")).toMatch(
			/doesn't hold the spaces/,
		);
	});

	it("is wrong when the version binds another bucket, or none, than the one kept", () => {
		expect(checkDeployed({ ...installed, filesBucket: "fresh" }, "loopback-files")).toMatch(
			/binds fresh.*loopback-files/,
		);
		const { filesBucket: _, ...none } = installed;
		expect(checkDeployed(none, "loopback-files")).toMatch(/binds no FILES bucket/);
	});
});
