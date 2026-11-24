import { describe, expect, it } from "vitest";
import { asks } from "../hooks/asking.ts";

/** When a message asks the person something: what the mod reads to tell a turn that ended asking. */

describe("a message", () => {
	it.each([
		["a question", "Shall I deploy?"],
		["a question and what follows it", "Want me to render it? It'd be 1080 wide."],
		["a question, then more in the same line", "Is that right? The docs say so."],
		["a question in bold", "Is it **Monday 19 Oct**?"],
		["a question in brackets", "The tests pass (is that right?)"],
		["a question in bold whole", "**Is that right?** It is in the docs."],
		["a question that ends in a quotation mark", 'It says "is that right?"'],
		["a question about some code", "Run `pnpm test`?"],
		["a question after the work", "The tests pass.\n\nShould I push?"],
		["a list of questions", "Two things:\n1. Which port?\n2. Which region?"],
		["a question and blank lines after it", "Which port?\n\n  \n"],
		["a decision handed over", "That's your call."],
		["a decision handed over in other words", "Whether to ship is done. It's your call."],
		["an offer to wait on", "Next is L1.5. Say the word and I'll start it."],
		["an offer, said plainly", "Say if you'd like the orange icon in the top bar too."],
		["a request for permission", "May I drive your Chrome for it"],
		["a request to be told", "Let me know how the demo goes."],
		["a request to be told which", "Tell me which region to use."],
		["a choice", "Here are two. Which one fits."],
		["an offer to do more", "Would you like the same for the docs"],
		["an offer, said shortly", "Want me to push it"],
	])("asks with %s", (_, message) => {
		expect(asks(message)).toBe(true);
	});

	it.each([
		["a statement", "Done. The tests pass."],
		["a question asked earlier in it", "Should I?\n\nNo: the tests already cover it."],
		["code holding a question mark", 'Run this:\n\n```\ncurl "$U/?x=1"\n```'],
		["code asking something", 'Run this:\n```\nprompt "Continue?"\n```'],
		["code asking something in a line", "It prints `Continue? [y/n]` now."],
		["a link holding a question mark", "Open `http://localhost/cb?code=1` to finish."],
		["a bare link holding a question mark", "Open http://localhost/cb?code=1 to finish."],
		["a table cell that is only a question mark", "| Plan | ? |\n| --- | --- |"],
		["a quoted question", "The draft:\n\n> Any questions? Just reply and let me know."],
		["a question in a title", 'The "Invited to one?" line stays as it is.'],
		["what it's waiting on", "Waiting on your call in Loopback."],
		["nothing", ""],
		["blank lines alone", "\n  \n"],
	])("asks nothing with %s", (_, message) => {
		expect(asks(message)).toBe(false);
	});
});
