/** A Service producer retains its full verified identity across renewals of policy claims. */
export function serviceResolutionClaims(
  claims: Readonly<Record<string, unknown>>,
) {
  return { identity: claims.identity };
}
