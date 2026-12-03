# Your own inbox

The Worker serves our inbox unless you say otherwise. You can serve one of your own instead.

## Serve the API alone

Set `LOOPBACK_INBOX_URL` to your front end's origin on every deploy:

```sh
LOOPBACK_INBOX_URL=https://inbox.example.com pnpm run deploy
```

The Worker then serves no pages and answers CORS for that origin only. Its links go to `/w/<space>`
and `/w/<space>/asks/<id>` on that origin, so your front end must serve those paths.

## What to build on

- **Any language:** the API's OpenAPI document is served at `/api/v1/openapi.json`.
- **TypeScript:** `@loopbacktools/client` has the REST calls, the live event socket and the inbox's
  state. It has a promise API for any framework and an Effect service, and doesn't use React.
- **React components:** `@loopbacktools/inbox` is our inbox as components, inside your own app.
- **The whole app:** `@loopbacktools/app` is our inbox with its header, routes and pages, composed with
  your own sign-in and workspaces. It is what this Worker serves.

The client is built in [loopback-server](https://github.com/LoopBackTools/loopback-server), and the
inbox and the app in [loopback-ui](https://github.com/LoopBackTools/loopback-ui).

## Set a content security policy

Agents write what the inbox shows. A markdown image or a Mermaid diagram can name any address for the
browser to load, and loading it would tell that address your IP and when you read the ask. A content
security policy stops this.

Use the Worker's own (`public/_headers`), or `INBOX_POLICY` from `@loopbacktools/inbox/policy`.
`policyProblems`, from the same place, checks a header you serve.

With the API on the Worker's origin, `connect-src` must name that origin and its `wss:` address.
`img-src` and `media-src` must name the Worker's origin too, because images and videos come from its
API.
