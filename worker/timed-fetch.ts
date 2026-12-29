/**
 * ─── NO REQUEST FROM THE MACHINE THAT PUBLISHES WAITS FOR EVER ───────────────
 *
 * The second instance of a fault already fixed once.
 *
 * src/lib/supabase.ts puts a sixty-second ceiling under every request the
 * BROWSER makes, because supabase-js sets no timeout on anything and a
 * connection that dies mid-flight never settles — not an error, not a result,
 * just a promise that stays pending. On a phone that was "טוען בלי סוף".
 *
 * worker/db.ts created its client with no such ceiling, and the worker is
 * worse off than the browser was: it has no user to close a screen. A hung
 * UPDATE there freezes the publishing loop behind one socket, with the machine
 * up, the program running and nothing on screen to say why. It is also the one
 * thing that can still silence the pulse timer (see worker/pulse.ts), because
 * a write that never settles holds its in-flight flag for ever.
 *
 * SAME NUMBER, TWO CEILINGS. Sixty seconds is longer than any query this
 * product legitimately makes and short enough to be an answer; storage moves
 * whole photographs, and cutting an upload at sixty seconds would break
 * publishing in order to fix a freeze — so storage gets a ceiling of its own,
 * ten minutes, rather than the none it used to get. The note below this one
 * says what that "none" cost.
 */
export const REQUEST_TIMEOUT_MS = 60_000;

/*
 * ─── 29.12.2026 · "EXEMPT" WAS A HOLE, AND A CUSTOMER FELL IN IT FOR 8 DAYS ──
 *
 * Storage used to get NO ceiling at all, and the reasoning above was right as
 * far as it went: sixty seconds would cut an honest upload of a video over a
 * slow uplink, and breaking publishing to fix a freeze is a bad trade.
 *
 * But "no ceiling" is not the only alternative to sixty seconds, and the note
 * above this one says what it costs — a write that never settles holds the
 * pulse's in-flight flag for ever. That is exactly what happened to a
 * customer's machine on 21.12 at 01:34, while the database was down: a
 * storage request stopped settling, and because it alone had no ceiling it
 * never aborted. The tick never finished, the pulse never wrote again, the
 * process never exited — so the desktop shell, which restarts the engine
 * thirty seconds after it exits, had nothing to react to.
 *
 * The window was open, the program was "running", and nothing published for
 * EIGHT AND A HALF DAYS. 325 publications sat past due. Measured, not
 * inferred: last_seen_at was 741,618 seconds old and every other request in
 * the product has a ceiling, so no other path produces that exact shape.
 *
 * Ten minutes keeps the original intent whole. The largest media this product
 * sends is a video of some tens of megabytes; ten minutes is far more than one
 * needs on any link a person would actually publish over, and it is still an
 * answer rather than a hang. A socket that has been dead for ten minutes is
 * not slow, it is gone.
 */
export const STORAGE_TIMEOUT_MS = 10 * 60_000;

/** Storage still gets its own, much larger ceiling — never none. */
export function ceilingFor(href: string): number {
  return href.includes('/storage/v1/') ? STORAGE_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
}

export function timedWorkerFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const canTime = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function';
  if (!canTime) return fetch(input, init);

  const ceiling = AbortSignal.timeout(ceilingFor(href));
  const caller = init?.signal;
  /* A caller's own abort is a decision; where the two cannot be combined it wins. */
  const signal = caller ? (typeof AbortSignal.any === 'function' ? AbortSignal.any([caller, ceiling]) : caller) : ceiling;
  return fetch(input, { ...init, signal });
}
