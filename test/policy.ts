/** The content security policy public/_headers serves every page and file under, directive by directive, and why. */
export const POLICY = {
	"default-src": ["'self'"],
	// Graphviz lays a dot diagram out in WebAssembly, in a worker the inbox starts from its own module.
	"script-src": ["'self'", "'wasm-unsafe-eval'"],
	"worker-src": ["'self'"],
	"style-src": ["'self'", "'unsafe-inline'"],
	// Uploads are read from this origin's API and drawn from blob: addresses. Nothing from outside.
	"img-src": ["'self'", "data:", "blob:"],
	"media-src": ["'self'", "data:", "blob:"],
	"font-src": ["'self'"],
	// The API and the events socket, on this origin.
	"connect-src": ["'self'"],
	"object-src": ["'none'"],
	"base-uri": ["'none'"],
	"form-action": ["'self'"],
	"frame-ancestors": ["'none'"],
};

/** A policy, as its directives and their sources. */
export const directives = (policy: string | null) =>
	Object.fromEntries(
		(policy ?? "").split(";").flatMap((directive) => {
			const [name, ...sources] = directive.trim().split(/\s+/);

			return name === undefined || name === "" ? [] : [[name, sources] as const];
		}),
	);
