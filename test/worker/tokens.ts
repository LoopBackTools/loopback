/**
 * The two people the test deployment's `LOOPBACK_TOKENS` lets in, each by their two tokens: their
 * inbox's, which answers, and their agents', which asks.
 */
export const TOKENS = {
	owner: {
		inbox: "owner-inbox-0123456789abcdef0123456789abcdef",
		agents: "owner-agents-0123456789abcdef0123456789abcdef",
	},
	ada: {
		inbox: "ada-inbox-0123456789abcdef0123456789abcdef01",
		agents: "ada-agents-0123456789abcdef0123456789abcdef01",
	},
} as const;
