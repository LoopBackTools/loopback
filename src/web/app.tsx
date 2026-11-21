import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Action, Actions, CardPage, createLoopbackApp } from "@loopbacktools/app";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { session, sessionAtom, tokenAtom, workspaces } from "./session.ts";

/** The app, signed in with the deployment's token, opening its one space. */
const Loopback = createLoopbackApp({ session, workspaces });

/**
 * The app as this Worker serves it. Where Loopback failed to say whose the token is, other than by
 * refusing it, the page says why, keeps the token, and offers to try again or sign out.
 */
export function App() {
	const current = useAtomValue(sessionAtom);
	const tryAgain = useAtomRefresh(sessionAtom);
	const setToken = useAtomSet(tokenAtom);

	if (!AsyncResult.isFailure(current)) {
		return <Loopback />;
	}

	const why = Option.match(AsyncResult.error(current), {
		onNone: () => "Loopback failed to say whose your token is.",
		onSome: (error) => error.message,
	});

	return (
		<CardPage title="Your inbox didn't open" description={why}>
			<Actions>
				<Action tone="secondary" wide onClick={() => setToken(null)}>
					Sign out
				</Action>
				<Action tone="primary" wide loading={current.waiting} onClick={tryAgain}>
					Try again
				</Action>
			</Actions>
		</CardPage>
	);
}
