/** Whether `text` is an http(s) url with a host. */
export function isHttpUrl(text: string): boolean {
  const parsed = URL.parse(text.trim());
  return parsed !== null && (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname !== "";
}
