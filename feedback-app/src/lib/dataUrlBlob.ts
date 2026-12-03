/**
 * Decodes a base64 data URL into a Blob locally. `fetch(dataUrl)` is blocked
 * by the app CSP (`connect-src` has no `data:`), so it fails on every phone.
 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  const header = comma < 0 ? "" : dataUrl.slice(0, comma);
  if (!header.startsWith("data:") || !header.endsWith(";base64")) throw new Error("bad_data_url");
  const mime = header.slice(5, -7) || "application/octet-stream";
  const bin = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}
