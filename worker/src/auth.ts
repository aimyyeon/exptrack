/** Constant-time-ish string comparison for the static personal bearer token. */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.max(ab.length, bb.length, 1);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i += 1) {
    const av = ab.length > 0 ? (ab[i % ab.length] ?? 0) : 0;
    const bv = bb.length > 0 ? (bb[i % bb.length] ?? 0) : 0;
    diff |= av ^ bv;
  }
  return diff === 0;
}

export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("Authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1]?.trim() ?? "";
  return token.length > 0 ? token : null;
}

export function isAuthorized(request: Request, expectedKey: string | undefined): boolean {
  if (!expectedKey) return false;
  const provided = extractBearerToken(request);
  if (!provided) return false;
  return timingSafeEqualStrings(provided, expectedKey);
}
