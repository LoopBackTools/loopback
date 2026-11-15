// Self-hosted Loopback, as one Worker: the shared edge in front, the core in this Worker behind it,
// and the inbox served as its assets. What is this deployment's own is its settings (./settings.ts).
import { budgetsFor, createEdge, planOf, rpcOf } from "@loopbacktools/server/edge";
import { exports } from "cloudflare:workers";
import { gateFrom, inboxFrom } from "./settings.ts";

/**
 * The edge, reaching the core through this Worker's own `Core` export, in-process: the runtime binds
 * each entrypoint a Worker exports, so no binding names the Worker and none crosses to another. Every
 * workspace is the one this Worker holds.
 */
export default createEdge<Env>({
	gate: gateFrom,
	cores: () => ({ of: () => rpcOf(exports.Core) }),
	budgets: (env) => budgetsFor(planOf(env.LOOPBACK_PLAN)),
	inbox: inboxFrom,
});

export { Core, Space } from "@loopbacktools/server/core";
