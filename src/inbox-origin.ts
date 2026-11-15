/**
 * Where the inbox is when it isn't this Worker, from `LOOPBACK_INBOX_URL`: the origin it names, or
 * `undefined` when it is unset or empty. The one reading of the setting, shared by the deploy
 * (cloudflare.config.ts and vite.config.ts, which bind it and build for it) and by the Worker (which
 * links to it), so a value one accepts the other reads the same way, and one the deploy would refuse
 * the Worker refuses too. A value that isn't an http(s) URL, such as one with no scheme, throws an
 * error that names the setting.
 */
export const inboxOrigin = (value: string | undefined): string | undefined => {
	const given = value?.trim() ?? "";
	if (given === "") return undefined;
	const refused = new Error(
		`LOOPBACK_INBOX_URL must be the origin the inbox is served from, such as https://inbox.example.com, not "${given}".`,
	);
	let url: URL;
	try {
		url = new URL(given);
	} catch {
		throw refused;
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") throw refused;
	return url.origin;
};
