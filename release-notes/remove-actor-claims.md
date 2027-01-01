Actor authentication now returns `{ identity, expiresAt? }`. Remove authored
`claimsSchema` declarations and read current membership or permissions in
`authorize`. An Actor can declare an `accessSchema` when its guards need typed
facts from the decision. Those private facts remain with the original
execution evidence. They stay out of browser snapshots and command
submissions.

Update ordinary contract payload adapters to return a payload synchronously.
Actor calls pass `{ payload, identity }` with the receiving Actor’s verified
identity. Trusted calls pass `{ payload }`. Use `AdapterRefused` in either
direction when a valid input is outside the receiving version’s supported
range. Actor upgrades adapt identity and private access independently.
