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

/** Returns the configured Poster token or null (route should answer 503). */
export function getPosterToken(): string | null {
  const token = process.env.POSTER_TOKEN?.trim();
  return token && token.length > 0 ? token : null;
}
