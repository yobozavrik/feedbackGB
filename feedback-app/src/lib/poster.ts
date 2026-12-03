const POSTER_API = "https://joinposter.com/api/";

export class PosterApiError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

/**
 * Server-only Poster request. The token lives in the URL, so it must never be
 * echoed into an error message or log. Read-only methods only in this app.
 */
export async function posterRequest<T>(
  method: string,
  params: Record<string, string>,
  token: string,
  signal?: AbortSignal,
): Promise<T> {
  const url = new URL(method, POSTER_API);
  url.searchParams.set("token", token);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

  let response: Response;
  try {
    const requestSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(20000)])
      : AbortSignal.timeout(20000);
    response = await fetch(url, { cache: "no-store", signal: requestSignal });
  } catch {
    throw new PosterApiError("poster_unavailable");
  }
  if (!response.ok) throw new PosterApiError("poster_unavailable");

  let body: { response?: T; error?: unknown };
  try {
    body = await response.json();
  } catch {
    throw new PosterApiError("poster_invalid_response");
  }
  if (!body || typeof body !== "object" || body.error || !("response" in body)) {
    throw new PosterApiError("poster_invalid_response");
  }
  return body.response as T;
}

/**
 * Error codes of {@link posterPost}. Only `poster_rejected` proves that Poster
 * did NOT perform the write (it answered with an `error` body). Every other
 * code means the outcome is unknown — the write may have been applied.
 */
export type PosterPostErrorCode =
  | "poster_rejected"
  | "poster_unavailable"
  | "poster_http_error"
  | "poster_invalid_response";

/** True when a failed write is known not to have been applied by Poster. */
export function isDefinitePosterRejection(err: unknown): boolean {
  return err instanceof PosterApiError && err.code === "poster_rejected";
}

/**
 * Server-only Poster POST request (write methods like storage.createMoving).
 * Token stays in the URL query; params go in the form-urlencoded body, so they
 * never leak via the URL. Supports Poster's nested keys, e.g. `ingredient[0][id]`.
 */
export async function posterPost<T>(
  method: string,
  token: string,
  body: Record<string, string>,
): Promise<T> {
  const url = new URL(method, POSTER_API);
  url.searchParams.set("token", token);
  const form = new URLSearchParams(body);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    // Timeout / network: the request may have reached Poster.
    throw new PosterApiError("poster_unavailable");
  }
  if (!response.ok) throw new PosterApiError("poster_http_error");

  let parsed: { response?: T; error?: unknown };
  try {
    parsed = await response.json();
  } catch {
    throw new PosterApiError("poster_invalid_response");
  }
  if (parsed && typeof parsed === "object" && parsed.error) {
    throw new PosterApiError("poster_rejected");
  }
  if (!parsed || typeof parsed !== "object" || !("response" in parsed)) {
    throw new PosterApiError("poster_invalid_response");
  }
  return parsed.response as T;
}

/** Returns the configured Poster token or null (route should answer 503). */
export function getPosterToken(): string | null {
  const token = process.env.POSTER_TOKEN?.trim();
  return token && token.length > 0 ? token : null;
}
