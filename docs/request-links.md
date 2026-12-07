# Request links v1

An agent posts an action summary in chat, followed by a link to the Honey app.
Honey opens the action's usual page with its signing panel already open.
A proposal request fills in the title, source link, amount and type on the
new proposal page. A support request shows the amount to add or withdraw on
the proposal page. A cancellation request opens the cancellation review for the
submitter of an open proposal. A vote request shows the requested choice on the
Decision page. Request values are locked. **Edit** clears the request and opens
the usual flow. The new proposal form keeps its prefilled values as editable fields.

The signing panel shows what will change and checks the request, the connected
account and the network. The wallet receives a transaction or batch only after
the member clicks the panel's confirmation button. If the wallet reports
atomic batch support on the connected chain, the member can approve the whole
proposal sequence together. Otherwise Honey opens each wallet prompt after
checking the previous receipt. The member can stop the remaining steps. Honey
asks for a fresh review if the plan, wallet or network changes or a check fails.

After the last receipt is verified, Honey opens the new or updated proposal or
the Decision that received the vote. The result page shows a one-time
confirmation with the transaction link when an explorer is available and the
message “You can tell your agent it's done.” Back skips the completed request,
and reloading the result page clears the confirmation. If the member has
already left the request page, Honey leaves them where they are.

## Format

Use `<app base URL>/#/request/<payload>`. Encode the UTF-8 bytes of
`JSON.stringify(request)` as unpadded base64url. The encoded payload can be at
most 2048 characters. Honey decodes the fragment in the browser, then replaces
that history entry with the regular action URL. The encoded payload is stored
in that entry's browser history state so reloading or returning to the entry
restores request mode. Back goes to the preceding entry. Copying the action
URL shares the regular page. Use the original request link to share the request.
Edit and successful completion clear the stored request.

Honey sends action parameters to its existing preview endpoints when the
action page opens with the expected wallet and the request checks pass. Links
carry parameters alone.

The top-level keys, in encoder order, are `v`, `chainId`, `account`, optional
`expires`, `action`, and `params`.

- `v` is the number `1`.
- `chainId` is a positive integer and must match the deployment.
- `account` is the expected signer's lowercase or EIP-55 checksummed address.
- `expires`, when supplied, is an integer Unix timestamp in seconds. The link
  expires at that time.
- `action` and `params` use the exact keys below. Unknown fields, wrong types,
  and whitespace-only strings are invalid.

| Action | Parameter keys in order |
| --- | --- |
| `proposal.create` | `title` (1–160 characters), `link` (HTTP, HTTPS or IPFS URL), `amount` (decimal string, zero for signaling), `stable` (literal `false`) |
| `conviction.support` | `proposalId` (integer decimal string), `amount` (positive decimal string) |
| `conviction.withdraw` | `proposalId` (integer decimal string), `amount` (positive decimal string) |
| `conviction.cancel` | `proposalId` (integer decimal string) |
| `decision.vote` | `voteId` (integer decimal string), `supports` (boolean) |

Amounts are in token units with up to 18 decimal places, for example `"10"` or
`"2.5"`. Use a leading zero for amounts below one and omit any redundant leading
zeros. For a funding proposal, the expected signer is the beneficiary. The app
checks the Agreement and deposit before presenting each proposal step.

## Fixed test vectors

Encoding is `JSON.stringify` of the object with keys in the order shown, then base64url without padding. Both repos must produce and accept exactly these strings.

- **proposal.create valid**
  - JSON: `{"v":1,"chainId":100,"account":"0x1111111111111111111111111111111111111111","action":"proposal.create","params":{"title":"Fixture signaling proposal","link":"https://example.org/forum/1","amount":"0","stable":false}}`
  - payload: `eyJ2IjoxLCJjaGFpbklkIjoxMDAsImFjY291bnQiOiIweDExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTEiLCJhY3Rpb24iOiJwcm9wb3NhbC5jcmVhdGUiLCJwYXJhbXMiOnsidGl0bGUiOiJGaXh0dXJlIHNpZ25hbGluZyBwcm9wb3NhbCIsImxpbmsiOiJodHRwczovL2V4YW1wbGUub3JnL2ZvcnVtLzEiLCJhbW91bnQiOiIwIiwic3RhYmxlIjpmYWxzZX19`
- **conviction.support valid**
  - JSON: `{"v":1,"chainId":100,"account":"0x1111111111111111111111111111111111111111","expires":4102444800,"action":"conviction.support","params":{"proposalId":"7","amount":"2.5"}}`
  - payload: `eyJ2IjoxLCJjaGFpbklkIjoxMDAsImFjY291bnQiOiIweDExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTEiLCJleHBpcmVzIjo0MTAyNDQ0ODAwLCJhY3Rpb24iOiJjb252aWN0aW9uLnN1cHBvcnQiLCJwYXJhbXMiOnsicHJvcG9zYWxJZCI6IjciLCJhbW91bnQiOiIyLjUifX0`
- **conviction.withdraw valid**
  - JSON: `{"v":1,"chainId":100,"account":"0x1111111111111111111111111111111111111111","action":"conviction.withdraw","params":{"proposalId":"7","amount":"1"}}`
  - payload: `eyJ2IjoxLCJjaGFpbklkIjoxMDAsImFjY291bnQiOiIweDExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTEiLCJhY3Rpb24iOiJjb252aWN0aW9uLndpdGhkcmF3IiwicGFyYW1zIjp7InByb3Bvc2FsSWQiOiI3IiwiYW1vdW50IjoiMSJ9fQ`
- **decision.vote valid**
  - JSON: `{"v":1,"chainId":100,"account":"0x1111111111111111111111111111111111111111","action":"decision.vote","params":{"voteId":"3","supports":true}}`
  - payload: `eyJ2IjoxLCJjaGFpbklkIjoxMDAsImFjY291bnQiOiIweDExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTEiLCJhY3Rpb24iOiJkZWNpc2lvbi52b3RlIiwicGFyYW1zIjp7InZvdGVJZCI6IjMiLCJzdXBwb3J0cyI6dHJ1ZX19`
- **expired (refuse: expired)**
  - JSON: `{"v":1,"chainId":100,"account":"0x1111111111111111111111111111111111111111","expires":1000000000,"action":"decision.vote","params":{"voteId":"3","supports":false}}`
  - payload: `eyJ2IjoxLCJjaGFpbklkIjoxMDAsImFjY291bnQiOiIweDExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTEiLCJleHBpcmVzIjoxMDAwMDAwMDAwLCJhY3Rpb24iOiJkZWNpc2lvbi52b3RlIiwicGFyYW1zIjp7InZvdGVJZCI6IjMiLCJzdXBwb3J0cyI6ZmFsc2V9fQ`
- **unknown key (refuse: invalid)**
  - JSON: `{"v":1,"chainId":100,"account":"0x1111111111111111111111111111111111111111","action":"decision.vote","params":{"voteId":"3","supports":true},"calldata":"0x00"}`
  - payload: `eyJ2IjoxLCJjaGFpbklkIjoxMDAsImFjY291bnQiOiIweDExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTExMTEiLCJhY3Rpb24iOiJkZWNpc2lvbi52b3RlIiwicGFyYW1zIjp7InZvdGVJZCI6IjMiLCJzdXBwb3J0cyI6dHJ1ZX0sImNhbGxkYXRhIjoiMHgwMCJ9`
- **oversized (refuse: too long)**: any payload longer than 2048 characters.
