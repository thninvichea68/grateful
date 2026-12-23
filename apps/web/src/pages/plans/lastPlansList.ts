// Where the user last was in Import Plans / Export Plans (path + filters, page, sort), so
// leaving a shipment returns there instead of the Import Plans default. Per browser tab.
const KEY = 'gs.lastPlansList';

export function rememberPlansList(pathname: string, search: string) {
  try {
    sessionStorage.setItem(KEY, pathname + search);
  } catch {
    /* storage unavailable: Back falls back to the plain list */
  }
}

/** The remembered list, or the plain list for the shipment's direction. */
export function lastPlansList(direction?: string | null): string {
  let saved: string | null = null;
  try {
    saved = sessionStorage.getItem(KEY);
  } catch {
    /* ignore */
  }
  if (saved?.startsWith('/plans/import') || saved?.startsWith('/plans/export')) return saved;
  return direction === 'EXPORT' ? '/plans/export' : '/plans/import';
}
