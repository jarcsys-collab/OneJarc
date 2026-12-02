# n8n workflows for JARC web apps

These files are for n8n workflows that JARC's web apps call. They are **not**
part of any website and are not published.

Now used by **Juno's chat** (`juno-ai-ui` sends each chat message to the
`/webhook/chat` webhook with `Authorization: Bearer <Microsoft token>`). The new
OneJarc on Railway no longer uses n8n.

## `verify-entra-token.js`: Microsoft sign-in check

Every webhook a browser app calls must run this check first, so that only
signed-in JARC users get answers, and the user's email and role come from
Microsoft rather than from whatever the browser sends.

### 0. Test that your n8n allows it (once, about 10 seconds)

The check uses Node's built-in `crypto` module and an HTTP request from inside
a Code node. Make a throwaway workflow with a Manual Trigger and a Code node
containing:

```js
const crypto = require('crypto');
const keys = await this.helpers.httpRequest({
  method: 'GET',
  url: 'https://login.microsoftonline.com/common/discovery/v2.0/keys',
  json: true
});
return [{ json: { crypto: typeof crypto.verify, keyCount: keys.keys.length } }];
```

Run it. Expected: `crypto: "function"` and a `keyCount` above 0.
If it errors with "Cannot find module 'crypto'" or "not allowed", stop and
report back: the check needs a different approach on your n8n plan.

### 1. Fill in the IDs

At the top of `verify-entra-token.js`, set `TENANT_ID` and `API_CLIENT_ID`
from Entra admin centre > App registrations > the calling app (for Juno: the
Juno registration) > Overview ("Directory (tenant) ID" and "Application
(client) ID"). They must be the same IDs as in that app's settings (Juno:
`juno-config.json`). These are public IDs, not secrets.

### 2. Wire it into each webhook workflow

Do this for Juno's chat workflow (`/webhook/chat`), and for any other webhook
a browser app calls:

```
Webhook ──► Code: Verify Microsoft token ──► IF {{ $json.auth.ok }} is true
                                               ├─ true  ──► (existing steps)
                                               └─ false ──► Respond to Webhook: 401
```

1. **Webhook node**
   - Respond: "Using 'Respond to Webhook' node".
   - Options > Allowed Origins (CORS): the calling app's origin only, for
     example Juno's `https://jarcsys-collab.github.io` (scheme and host, no
     path). The browser's preflight must allow the `Authorization` and
     `Content-Type` headers.
2. **Code node** ("Verify Microsoft token"): mode "Run Once for All Items",
   paste the whole file.
3. **IF node**: condition Boolean `{{ $json.auth.ok }}` is true.
4. **False branch → Respond to Webhook**: Respond With JSON, response code 401,
   body `{ "success": false, "error": "Please sign in again." }`.
5. **True branch → existing steps**, changed to use the verified identity:
   - email: `{{ $json.auth.email }}`
   - name: `{{ $json.auth.name }}`
   - roles: `{{ $json.auth.roles }}` (`user`, `admin`)
   - Ignore any `email` or `role` in `$json.body`.
   - Admin-only webhooks (create, edit, remove, …) add a second IF:
     `{{ $json.auth.roles.includes('admin') }}`, else respond 403.
6. Every path ends in a **Respond to Webhook** node (success responses too).

### 3. Test it

Until the app sends the token, its calls will get 401. So switch Juno's live
chat webhook over at the same time as the new Juno (Microsoft sign-in) is
published. To try it earlier, duplicate the workflow under a new webhook path
(for example `chat-sso`), point a test copy of `juno-config.json` at it, and
test there.

| Test | Expected |
|---|---|
| No `Authorization` header | 401, reason "Missing or malformed Authorization header." |
| A chat message from Juno, signed in with a JARC account | Passes; `auth.email` is the JARC email |
| Expired token (older than about 1 hour) | 401, reason "Token has expired." |
| Non-admin calls an admin webhook | 403 |

The `reason` is in the Code node output (execution log), so you can see why
a call was refused without sending details to the browser.
