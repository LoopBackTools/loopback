/** A JSON value, as `JSON.parse` reads one: what `cf`, a deployment or its API prints, before it is read. */
export type Json = string | number | boolean | null | ReadonlyArray<Json> | JsonObject;

/** A JSON object: its fields, each a JSON value. */
export type JsonObject = { readonly [key: string]: Json };
