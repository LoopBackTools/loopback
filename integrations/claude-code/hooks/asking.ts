/**
 * Whether a turn ended by asking the person something in the conversation, read on this machine from
 * the agent's own last message.
 */

/**
 * A sentence that asks: one that ends in a question mark (a lone `?` in a table cell or `?code=` in a
 * URL doesn't), or that hands the person a decision in so many words.
 */
const ASKING = new RegExp(
	[
		String.raw`\S\?(?:[*_)]*\s|[*_)"']*(?:\n|$))`,
		String.raw`\blet me know\b`,
		String.raw`\btell me (?:which|what|if|whether|how)\b`,
		String.raw`\bwhich (?:one|option|would you)\b`,
		String.raw`\b(?:do|would) you (?:want|like|prefer|rather)\b`,
		String.raw`\bwant me to\b`,
		String.raw`\b(?:should|shall|may) I\b`,
		String.raw`\bsay the word\b`,
		String.raw`\bsay (?:so )?if you\b`,
		String.raw`\b(?:it's|its|that's|thats) your call\b`,
	].join("|"),
	"i",
);

/**
 * Whether the last paragraph of a message asks the person something. Code and quoted text are someone
 * else's words, not the agent's: a fenced block goes, inline code reads as a word, and a quoted line
 * goes.
 */
export const asks = (message: string): boolean => {
	const own = message
		.replaceAll(/```[\s\S]*?```/g, "")
		.replaceAll(/`[^`\n]*`/g, "code")
		.split("\n")
		.filter((line) => !/^\s*>/.test(line))
		.join("\n");

	const last = own.split(/\n[ \t]*\n/).findLast((paragraph) => /\S/.test(paragraph));

	return last !== undefined && ASKING.test(last);
};
