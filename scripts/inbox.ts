/**
 * Where the inbox is when it isn't this Worker, from `LOOPBACK_INBOX_URL` at deploy time: the origin
 * it names, or `undefined` when it is unset. Set, cloudflare.config.ts binds it and gives the Worker
 * no assets, and vite.config.ts builds the Worker alone. A value that isn't an http(s) URL is refused
 * when the config loads, before anything is built or deployed.
 */
export const inboxOrigin = (
	value: string | undefined = process.env["LOOPBACK_INBOX_URL"],
): string | undefined => {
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
