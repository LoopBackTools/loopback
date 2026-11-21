import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A headless Chrome on a profile of its own, driven over the DevTools protocol through Node's own
 * WebSocket, for the checks only a browser can make: what a page's content security policy lets it
 * load. It is the Chrome on this machine, `CHROME_PATH` or the usual place for one (GitHub's Ubuntu
 * runners have it), and the profile is removed when it closes.
 */

const CHROMES = [
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"/usr/bin/google-chrome",
	"/usr/bin/google-chrome-stable",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
];

const chromePath = (): string => {
	const given = process.env["CHROME_PATH"];

	if (given !== undefined && given !== "") {
		if (!existsSync(given)) {
			throw new Error(`CHROME_PATH names ${given}, which isn't there.`);
		}

		return given;
	}

	const found = CHROMES.find((path) => existsSync(path));

	if (found === undefined) {
		throw new Error(
			`No Chrome to check the inbox's page in: install Chrome, or set CHROME_PATH to one. Looked in ${CHROMES.join(", ")}.`,
		);
	}

	return found;
};

interface Message {
	readonly id?: number;
	readonly method?: string;
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- DevTools' JSON, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	readonly params?: Record<string, unknown>;
	readonly sessionId?: string;
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- DevTools' JSON, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	readonly result?: Record<string, unknown>;
	readonly error?: { readonly message: string };
}

/** One tab. */
export interface Tab {
	/** Loads `url`, and waits for its load event. */
	readonly goto: (url: string) => Promise<void>;
	/** What `expression` evaluates to in the page, awaited, as JSON carries it. */
	readonly evaluate: <T>(expression: string) => Promise<T>;
	/** Runs `source` in every document the tab loads from now on, before the page's own scripts. */
	readonly beforeEachLoad: (source: string) => Promise<void>;
}

export interface Chrome {
	readonly tab: () => Promise<Tab>;
	/** Stops Chrome, and removes its profile. */
	readonly close: () => Promise<void>;
}

export const launch = async (): Promise<Chrome> => {
	// Which Chrome first, so a machine without one is told so before anything is made.
	const path = chromePath();
	const profile = mkdtempSync(join(tmpdir(), "loopback-chrome-"));

	const chrome = spawn(
		path,
		[
			"--headless=new",
			"--remote-debugging-port=0",
			`--user-data-dir=${profile}`,
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-gpu",
			"about:blank",
		],
		{ stdio: ["ignore", "ignore", "pipe"] },
	);

	const exited = new Promise<void>((resolve) => {
		chrome.once("exit", () => resolve());
	});

	const close = async () => {
		// A Chrome that never started (a failed spawn) has no pid, and never exits.
		if (chrome.pid !== undefined && chrome.exitCode === null && chrome.signalCode === null) {
			chrome.kill();
			await exited;
		}

		rmSync(profile, { recursive: true, force: true });
	};

	let socket: WebSocket;

	try {
		const url = await new Promise<string>((resolve, reject) => {
			let said = "";
			chrome.stderr.on("data", (chunk: Buffer) => {
				said += chunk.toString();
				const listening = /DevTools listening on (ws:\/\/\S+)/.exec(said)?.[1];

				if (listening !== undefined) {
					resolve(listening);
				}
			});
			chrome.once("exit", (code) => reject(new Error(`Chrome exited (${code}):\n${said}`)));
			chrome.once("error", reject);
		});

		socket = new WebSocket(url);
		await new Promise((resolve, reject) => {
			socket.addEventListener("open", resolve, { once: true });
			socket.addEventListener("error", reject, { once: true });
		});
	} catch (error) {
		await close();
		throw error;
	}

	let last = 0;

	const pending = new Map<
		number,
		// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- DevTools' JSON, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
		{ resolve: (result: Record<string, unknown>) => void; reject: (error: Error) => void }
	>();

	const events = new Set<(message: Message) => void>();
	socket.addEventListener("message", (event) => {
		// SAFETY: DevTools sends JSON messages in this shape.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a DevTools message, read as this shape; checking it would add a refusal.
		const message = JSON.parse(String(event.data)) as Message;

		if (message.id === undefined) {
			for (const listener of events) {
				listener(message);
			}

			return;
		}

		const waiting = pending.get(message.id);
		pending.delete(message.id);

		if (message.error === undefined) {
			waiting?.resolve(message.result ?? {});
		} else {
			waiting?.reject(new Error(message.error.message));
		}
	});

	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- DevTools' JSON, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
		// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- DevTools' JSON, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
		new Promise<Record<string, unknown>>((resolve, reject) => {
			last += 1;
			pending.set(last, { resolve, reject });
			const message = { id: last, method, params };
			socket.send(JSON.stringify(sessionId ? { ...message, sessionId } : message));
		});

	const tab = async (): Promise<Tab> => {
		const { targetId } = await send("Target.createTarget", { url: "about:blank" });

		// SAFETY: DevTools answers Target.attachToTarget with the session's id.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DevTools' reply, read as this shape; checking it would add a refusal.
		const { sessionId } = (await send("Target.attachToTarget", { targetId, flatten: true })) as {
			sessionId: string;
		};

		// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- DevTools' JSON, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
		const command = (method: string, params: Record<string, unknown> = {}) =>
			send(method, params, sessionId);

		await command("Page.enable");

		return {
			goto: async (url) => {
				const loaded = new Promise<void>((resolve) => {
					const listener = (message: Message) => {
						if (message.sessionId === sessionId && message.method === "Page.loadEventFired") {
							events.delete(listener);
							resolve();
						}
					};

					events.add(listener);
				});

				const navigated = await command("Page.navigate", { url });

				// oxlint-disable-next-line anti-slop/no-runtime-typeof -- DevTools names a failed navigation by an errorText string; another check would take other replies as failures.
				if (typeof navigated["errorText"] === "string") {
					throw new Error(`${url} didn't load: ${navigated["errorText"]}`);
				}

				await loaded;
			},
			evaluate: async <T>(expression: string) => {
				const evaluated = await command("Runtime.evaluate", {
					expression,
					awaitPromise: true,
					returnByValue: true,
				});

				// SAFETY: DevTools gives exceptionDetails in this shape, when a script throws.
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DevTools' exceptionDetails, read as this shape; checking it would add a refusal.
				const thrown = evaluated["exceptionDetails"] as
					| { readonly exception?: { readonly description?: string }; readonly text?: string }
					| undefined;

				if (thrown !== undefined) {
					throw new Error(thrown.exception?.description ?? thrown.text ?? "It threw.");
				}

				// SAFETY: the caller asks for the type the script's value has.
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the evaluated value, read as the caller's type; checking it would add a refusal.
				return (evaluated["result"] as { readonly value?: T }).value as T;
			},
			beforeEachLoad: async (source) => {
				await command("Page.addScriptToEvaluateOnNewDocument", { source });
			},
		};
	};

	return {
		tab,
		close: async () => {
			socket.close();
			await close();
		},
	};
};
