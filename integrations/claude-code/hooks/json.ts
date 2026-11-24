/** JSON as the mod reads it, of Loopback's answers and of what Claude Code's events carry. */

/** A JSON value. */
export type Json = string | number | boolean | null | ReadonlyArray<Json> | JsonObject;

/** A JSON object: its fields, each a JSON value. */
export type JsonObject = { readonly [key: string]: Json };

/** A value's fields, when it is an object; none when it isn't. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- conflict: an event's input and a tool's result are unknown in Claude Code's own types, and this is where they are read.
export const fieldsOf = (value: unknown): JsonObject =>
	// SAFETY: what Claude Code hands a mod, and what JSON.parse reads, is JSON; an array's fields are its items.
	// oxlint-disable-next-line anti-slop/no-runtime-typeof, typescript/no-unsafe-type-assertion -- conflict: a mod loads no package, so no schema reads it.
	typeof value === "object" && value !== null ? (value as JsonObject) : {};

/** The fields of the object a text is the JSON of; none when it is no object's. */
export const fieldsIn = (text: string): JsonObject => {
	try {
		return fieldsOf(JSON.parse(text));
	} catch {
		return {};
	}
};

/** A JSON value, when it is a text. */
export const textOf = (value: Json | undefined): string | undefined =>
	// oxlint-disable-next-line anti-slop/no-runtime-typeof -- conflict: a mod loads no package, so no schema reads it.
	typeof value === "string" ? value : undefined;
