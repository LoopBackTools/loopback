import { Action, CardPage, Field } from "@loopbacktools/app";
import { useAtomRefresh, useAtomSet } from "@effect/atom-react";
import { Cause, Exit } from "effect";
import { Atom } from "effect/reactivity";
import { useState } from "react";
import type { FormEvent } from "react";
import { sessionAtom, signInAtom, tokenAtom } from "./session.ts";

/** Signing in with the token the deployment was set up with. */
export function SignIn() {
	const setToken = useAtomSet(tokenAtom);
	const refreshSession = useAtomRefresh(sessionAtom);
	const signIn = useAtomSet(signInAtom, { mode: "promiseExit" });
	const [token, setDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError(undefined);
		const exit = await signIn(token.trim());
		setBusy(false);

		if (Exit.isSuccess(exit)) {
			// The page may already hold this token, refused when it opened and taken now, and keeping an
			// equal token changes nothing the session reads. So the session is found out again, in the
			// same batch, once whichever token it is.
			Atom.batch(() => {
				setToken(exit.value.token);
				refreshSession();
			});

			return;
		}

		const failure = Cause.squash(exit.cause);
		setError(failure instanceof Error ? failure.message : "That token was not accepted.");
	};

	return (
		<CardPage
			title="Sign in to Loopback"
			description="Paste your inbox token, the one that answers."
		>
			<form onSubmit={(event) => void submit(event)} className="flex flex-col gap-2.5">
				<Field
					label="Inbox token"
					size="lg"
					type="password"
					autoComplete="current-password"
					value={token}
					onChange={(event) => setDraft(event.target.value)}
					error={error}
				/>
				<Action tone="primary" type="submit" wide loading={busy} disabled={token.trim() === ""}>
					Sign in
				</Action>
			</form>
			<p className="text-[14px] leading-[21px] text-kumo-subtle">
				Your inbox token, from LOOPBACK_TOKENS when Loopback was deployed. It stays in this browser.
			</p>
		</CardPage>
	);
}
