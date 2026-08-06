/** Impact rotates this when verification is restarted — update when client sends a new snippet. */
export const IMPACT_VERIFICATION_ID = "a942d3d1-b171-4a30-9b6b-08f2b53801bc";

export const IMPACT_VERIFICATION_TEXT = `Impact-Site-Verification: ${IMPACT_VERIFICATION_ID}`;

/**
 * Travelpayouts partner script.
 *
 * The client supplied this as a WordPress snippet wrapped in plugin-specific
 * attributes (nowprocket, data-noptimize, wpfc-render, seraph-accel) that tell
 * various caching plugins to leave it alone. None of those mean anything here;
 * the only thing that matters is that the file loads on every page.
 *
 * The number in it is the account's partner marker — the id every
 * Travelpayouts click is attributed to. Loading this is also what verifies
 * askraghadai.com with Travelpayouts, which is a prerequisite for the Hotels
 * API access request.
 */
export const TRAVELPAYOUTS_MARKER = "547492";

/**
 * Used exactly as the client supplied it. The path segment is not something to
 * reconstruct from the marker — it is an opaque identifier issued by
 * Travelpayouts, and a URL assembled from a guess loads nothing while looking
 * entirely plausible in the source.
 */
export const TRAVELPAYOUTS_SCRIPT_SRC = "https://emrldtp.cc/NTQ3NDky.js?t=547492";
