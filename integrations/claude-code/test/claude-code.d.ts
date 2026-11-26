/**
 * The part of Claude Code's mods API the mod uses, as the types Claude Code 2.1.332 writes for a mod
 * say it (`.claude-plugin/types/claude-code/index.d.ts`), which it writes on the machine it runs on and
 * publishes in no package.
 */
import type { JsonObject } from "../hooks/json.ts";

/** Claude Code's answer to connecting an MCP server: the name it runs under, or why it doesn't. */
export type McpConnectResult =
	| { readonly isConnected: true; readonly server: string }
	| { readonly isConnected: false; readonly reason: string; readonly message: string };

export interface McpToolResult {
	readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
	readonly isError: boolean;
}

/** The mods API, `$`. */
export interface EngineInterface {
	readonly clock: {
		readonly sleep: (ms: number, options?: { readonly signal?: AbortSignal }) => Promise<void>;
	};
	readonly mcp: {
		readonly connect: (server: string) => Promise<McpConnectResult>;
		readonly call: (server: string, tool: string, args?: JsonObject) => Promise<McpToolResult>;
	};
	readonly process: {
		/** Runs a command by its argument vector, no shell, in `cwd` (the session's when absent). */
		readonly run: (
			argv: ReadonlyArray<string>,
			init?: { readonly cwd?: string },
		) => Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>;
	};
	readonly prompt: {
		readonly submit: (prompt: { readonly text: string }) => Promise<{ readonly drop?: string }>;
	};
	readonly session: {
		readonly id: () => Promise<string>;
		/** Where the session started, or where `/cd` or a worktree took it: a shell's `cd` doesn't move it. */
		readonly root: () => Promise<string>;
		/** The directory the session runs in. */
		readonly cwd: () => Promise<string>;
	};
	readonly ui: { readonly log: (text: string) => void };
}

/** What AskUserQuestion, ExitPlanMode and any other tool's call carries. */
export interface ToolCallInput {
	readonly tool: string;
	readonly agentId?: string;
}

export interface ToolCallResult {
	readonly deny?: string;
	readonly isError?: boolean;
	readonly result?: unknown;
}

export interface ToolCheckInput {
	readonly tool: string;
	readonly input: unknown;
	readonly agentId?: string;
}

export interface ToolCheckResult {
	readonly decision: "allow" | "ask" | "deny";
	readonly reason?: string;
}

/**
 * `tool.judge`'s question: `tool.check`'s, about a real call auto mode is about to ask its classifier
 * about (Claude Code 2.1.326 and later).
 */
export type ToolJudgeInput = ToolCheckInput & { readonly tool_use_id: string };

/**
 * A verdict on one call. From the classifier, `allow` and `deny` are its verdict and `ask` says it gave
 * none; from a hook, `ask` puts the call to a person, a deny where nobody can be asked.
 */
export interface ToolJudgeResult {
	readonly decision: "allow" | "ask" | "deny";
	readonly reason?: string;
	readonly plugin?: string;
}

/** Where a prompt came from; `composer` is the person's own Enter at the terminal. */
export interface PromptOrigin {
	readonly kind: string;
}

export interface PromptSubmitInput {
	readonly text: string;
	/** The turn it was typed over or delivered into, when one was running. */
	readonly turnId?: string;
	readonly origin: PromptOrigin;
}

/** The prompt that entered, or why it didn't. */
export interface PromptSubmitResult {
	readonly text?: string;
	readonly drop?: string;
}

export interface TurnCompleteInput {
	readonly answer: string;
	readonly reason: "answer" | "aborted" | "refusal" | "error";
	readonly agentId?: string;
}

/** A line to show, or nothing. */
export interface Line {
	readonly text?: string;
}

/** Each event the mod hears: what it carries, and what its hooks answer. */
export interface Events {
	readonly "prompt.submit": {
		readonly input: PromptSubmitInput;
		readonly result: PromptSubmitResult;
	};
	readonly "session.end": { readonly input: { readonly reason: string }; readonly result: Line };
	readonly "tool.call": { readonly input: ToolCallInput; readonly result: ToolCallResult };
	readonly "tool.check": { readonly input: ToolCheckInput; readonly result: ToolCheckResult };
	readonly "tool.judge": { readonly input: ToolJudgeInput; readonly result: ToolJudgeResult };
	readonly "turn.complete": { readonly input: TurnCompleteInput; readonly result: Line };
}

export type Hook<Event extends keyof Events> = (
	$: EngineInterface,
	e: Events[Event]["input"],
	next: (e: Events[Event]["input"]) => Promise<Events[Event]["result"]>,
) => Promise<Events[Event]["result"]>;

/** Which calls a hook on a tool's event runs for. */
export interface Matcher {
	readonly tool: string | RegExp;
}

/** Registers a hook on an event, for the calls a matcher names, or every one. */
export type On = <Event extends keyof Events>(
	event: Event,
	...registered: readonly [hook: Hook<Event>] | readonly [matcher: Matcher, hook: Hook<Event>]
) => void;
