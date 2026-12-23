# Design links (release 3, US-903)

The UX/UI design form keeps links to the design files (Figma, Adobe XD, Miro or any other tool). The design stays in that tool; the platform never opens or stores it.

## Check link

A person who writes the design can press **Check link** on a saved link. The API then asks the address once and keeps only:

- whether it answered (`ok`), the HTTP status, or why not (`NOT_HTTPS`, `PRIVATE_ADDRESS`, `NOT_FOUND`, `TIMEOUT`, `NO_ANSWER`, `HTTP_<status>`);
- who asked and when.

The answer is stored in `link_checks` (one row per item and address, company-isolated like every table). A link that did not answer gives the warning *link_unreachable* on Submit; it never stops Submit, because a design tool may need a sign-in that the platform does not have. An answer "sign in first" (401, 403) counts as answered.

## What the check may call

The address is typed by a person, so the call is guarded (`apps/api/src/items/link-checker.ts`):

- Only links saved in the item's draft can be checked (`LINK_NOT_SAVED` otherwise), and only by its editors.
- https on port 443 only, without a user name or password in the link.
- The host is resolved once; if any address it resolves to is private, loopback, link-local, shared, reserved or multicast (IPv4 or IPv6, including IPv4 written as IPv6), nothing is sent (`PRIVATE_ADDRESS`).
- The request goes to the address that was checked, so a second lookup cannot point it elsewhere.
- One `HEAD` request, no redirect followed, no body read, 5-second limit.
- An answer younger than 30 seconds is reused.

## Settings

| Variable | Meaning |
| --- | --- |
| `LINK_CHECK` | `live` (default) or `fake`. `fake` calls nothing: hosts ending in `.invalid` or `.test` don't answer, others do. Refused in production. |

The API needs outbound https to the design tools the companies use. Where the network only allows listed hosts, add those tools' hosts, or links will show *No answer*.
