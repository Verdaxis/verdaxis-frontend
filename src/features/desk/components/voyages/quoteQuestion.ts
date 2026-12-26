/** Only ordinary vessel and port labels belong in an editable chat question.
 * Other voyages can still be reviewed and checked in the manual form. */
export function canSuggestQuotes({ vessel, port }: { vessel: string; port: string }) {
  return [vessel, port].every(label => /^[\p{L}\p{M}\p{N} .’'()-]+$/u.test(label));
}
