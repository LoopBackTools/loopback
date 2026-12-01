// Self-hosted Loopback, as one Worker: the shared edge in front, the core in this Worker behind it,
// and the inbox served as its assets. What is this deployment's own is its settings (./settings.ts).
// The core keeps each person's asks in a store of their own, `Person`, and the workspace's groups
// and what is shared with whom in `Space`. A live thread's room, `Room`, is a facet of its owner's
// store.
import { budgetsFor, createEdge, rpcOf } from "@loopbacktools/server/edge";
import { exports } from "cloudflare:workers";
import { gateFrom, inboxFrom, peopleFrom, planOf } from "./settings.ts";

/**
 * The edge, reaching the core through this Worker's own `Core` export, in-process: the runtime binds
 * each entrypoint a Worker exports, so no binding names the Worker and none crosses to another. Every
 * workspace is the one this Worker holds, and a group can hold the people the settings name.
 */
export default createEdge<Env>({
	gate: gateFrom,
	cores: () => ({ of: () => rpcOf(exports.Core) }),
	budgets: (env) => budgetsFor(planOf(env.LOOPBACK_PLAN)),
	inbox: inboxFrom,
	people: peopleFrom,
});

export { Core, Person, Room, Space } from "@loopbacktools/server/core";
