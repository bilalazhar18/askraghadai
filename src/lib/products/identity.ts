/**
 * One definition of "these two rows are the same store".
 *
 * There were three before, and they disagreed. Retrieval collapsed rows with
 * a key that strips everything but letters and digits; the affiliate import
 * compared names with the spaces left in, so "Ali Express" from the sheet and
 * "Aliexpress" from the network looked like different partners and both stayed
 * live; and the clean-up script used a third form again. A store that one
 * layer treats as a duplicate and another treats as new is a store that comes
 * back every time it is retired.
 *
 * Spaces and punctuation carry no identity for a brand name — "Bloomingdale's",
 * "Bloomingdales" and "BLOOMINGDALES" are one shop — so they go.
 */
export function partnerIdentityKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9؀-ۿ]/g, "");
}
