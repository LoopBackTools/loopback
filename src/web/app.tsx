import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import {
	Action,
	Actions,
	CardPage,
	createLoopbackApp,
	groupsMenuItem,
	groupsPages,
} from "@loopbacktools/app";
import { INBOX_ROUTES } from "@loopbacktools/client";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { session, sessionAtom, tokenAtom, workspaces } from "./session.ts";

/** The one space the token gate opens, as whoami names it: the server's `DEFAULT_SPACE`. */
const SPACE = "default";

/**
 * The app, signed in with the deployment's token, opening its one space. With no settings page of
 * its own, the deployment's groups open from the person's menu, beside signing out.
 */
const Loopback = createLoopbackApp({
	session,
	workspaces,
	extensions: {
		pages: groupsPages(`${INBOX_ROUTES.space}/groups`),
		accountMenu: [groupsMenuItem(SPACE)],
	},
});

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
