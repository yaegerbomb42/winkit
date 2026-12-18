/**
 * Pick which realtime relay to use before opening the Socket.IO connection.
 *
 * Production has two candidates on the same TLS host (shared/protocol-v1.ts
 * resolveServerEndpoints): the dedicated stickshot-mp relay and yaeger-api's
 * compatible relay. A wrong WebSocket path on that host is answered by the
 * default upstream, which accepts the upgrade and then never speaks
 * Engine.IO, so a socket attempt would hang until its timeout. Instead each
 * candidate gets a quick HTTP polling handshake, which fails fast (404 or a
 * CORS error) when the path is not a Socket.IO server.
 */

import { handshakeUrl, isEngineIoOpen, type MpEndpoint } from '../../shared/protocol-v1.ts';

export type FetchLike = (url: string, init?: { signal?: AbortSignal; cache?: RequestCache; credentials?: RequestCredentials }) => Promise<{ ok: boolean; text(): Promise<string> }>;

export const PROBE_TIMEOUT_MS = 2500;

/** True when the endpoint answers a real Engine.IO v4 handshake in time. */
export async function probeEndpoint(ep: MpEndpoint, fetchImpl: FetchLike | undefined = globalThis.fetch as FetchLike | undefined, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
  if (!fetchImpl) return false;
  const ctrl = typeof AbortController === 'undefined' ? null : new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => { ctrl?.abort(); resolve(false); }, timeoutMs);
  });
  const attempt = (async () => {
    try {
      const res = await fetchImpl(handshakeUrl(ep), { signal: ctrl?.signal, cache: 'no-store', credentials: 'omit' });
      if (!res.ok) return false;
      // The page's API bridge turns network errors into synthetic 200 JSON
      // replies, so only a genuine Engine.IO open packet counts.
      return isEngineIoOpen(await res.text());
    } catch {
      return false;
    }
  })();
  try {
    return await Promise.race([attempt, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * First candidate that answers the handshake. A single candidate (explicit
 * override, build-time URL, local dev) is returned without probing so the
 * normal connect path reports its errors. When every probe fails the last
 * candidate is returned and connect() shows the friendly offline message.
 */
export async function pickEndpoint(candidates: MpEndpoint[], fetchImpl?: FetchLike, timeoutMs = PROBE_TIMEOUT_MS): Promise<MpEndpoint> {
  if (candidates.length === 0) throw new Error('no realtime relay configured');
  if (candidates.length === 1) return candidates[0];
  for (const ep of candidates) {
    if (await probeEndpoint(ep, fetchImpl ?? (globalThis.fetch as FetchLike | undefined), timeoutMs)) return ep;
  }
  return candidates[candidates.length - 1];
}
