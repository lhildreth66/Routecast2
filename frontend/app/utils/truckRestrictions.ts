/** Decides what error/info text (if any) to show after a truck-restrictions search.
 * A backend-provided `message` means the lookup itself failed/degraded (e.g. every Overpass
 * mirror was down) -- an empty `restrictions` array in that case means "unknown", never
 * "confirmed clear", so the backend's own honest message must always take priority over the
 * generic "No truck restrictions found" text, which is only ever correct for a genuine,
 * successfully-confirmed zero-result search. */
export function getTruckRestrictionsResultMessage(
  restrictions: unknown[] | null | undefined,
  backendMessage: string | null | undefined
): string {
  if (backendMessage) return backendMessage;
  if (!restrictions || restrictions.length === 0) {
    return 'No truck restrictions found in this area. Try increasing the search radius.';
  }
  return '';
}
