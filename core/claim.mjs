// A claim's lease is honoured for 5 minutes past its time, so a small clock difference between machines does not
// end it early. The claim check and the board's "claim ended" text share this rule, so the text appears only after
// the claim stops blocking other writers.
export const CLAIM_TOLERANCE_MS = 5 * 60 * 1000;

const leaseTime = (data) => (typeof data?.assignee === 'string' && data.assignee.trim()
  && typeof data.lease === 'string' ? Date.parse(data.lease) : NaN);

/** True while the card's lease (with tolerance) still protects its claim at `now` (milliseconds). */
export const claimLive = (data, now) => {
  const lease = leaseTime(data);
  return Number.isFinite(lease) && now <= lease + CLAIM_TOLERANCE_MS;
};

/**
 * The claim that ended at `now`: an assignee with a lease that has run out, or null. A card without a lease (a
 * hand-typed assignee) never had a claim, so it has none that ended.
 * @returns {{ assignee: string, lease: string } | null}
 */
export function endedClaim(data, now) {
  const lease = leaseTime(data);
  return Number.isFinite(lease) && now > lease + CLAIM_TOLERANCE_MS
    ? { assignee: String(data.assignee), lease: data.lease } : null;
}
