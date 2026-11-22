/**
 * The remover: a Worker scripts/remove-person.ts runs on this machine, never deployed, whose `CORE`
 * is the deployment's `Core` entrypoint. Asked on localhost, it makes the one call the script names.
 */

/** The core's one call this Worker makes, as `@loopbacktools/server/rpc`'s `CoreRpc` has it. */
interface Core {
	readonly removePerson: (space: string, person: string) => Promise<void>;
}

interface Env {
	readonly CORE: Core;
}

export default {
	fetch: async (request: Request, env: Env): Promise<Response> => {
		const query = new URL(request.url).searchParams;
		const space = query.get("space");
		const person = query.get("person");

		if (request.method !== "POST" || space === null || person === null) {
			return new Response("POST /?space=<space>&person=<person>", { status: 400 });
		}

		try {
			await env.CORE.removePerson(space, person);
		} catch (error) {
			// The core fails a call with fixed text, which names nothing anyone wrote.
			return new Response(error instanceof Error ? error.message : "It failed.", { status: 502 });
		}

		return new Response(null, { status: 204 });
	},
};
