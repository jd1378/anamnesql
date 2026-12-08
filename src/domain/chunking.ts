import type { TokenCounter } from "./ports.ts";

/**
 * Splits text into pieces of at most maxTokens, preferring paragraph, then line, then sentence,
 * then word boundaries, so one huge paste never becomes one oversized extraction prompt.
 */
export function splitText(text: string, maxTokens: number, count: TokenCounter): string[] {
  if (maxTokens < 1) throw new RangeError("maxTokens must be at least 1");
  if (count(text) <= maxTokens) return [text];
  for (const separator of [/\n\s*\n/, /\n/, /(?<=[.!?。؟])\s+/, /\s+/]) {
    const parts = text.split(separator).filter((p) => p.trim());
    if (parts.length < 2) continue;
    const chunks: string[] = [];
    let current = "";
    for (const part of parts) {
      const joined = current ? `${current}\n${part}` : part;
      if (count(joined) <= maxTokens) {
        current = joined;
        continue;
      }
      if (current) chunks.push(current);
      if (count(part) <= maxTokens) current = part;
      else {
        chunks.push(...splitText(part, maxTokens, count));
        current = "";
      }
    }
    if (current) chunks.push(current);
    return chunks;
  }
  // No separators left: cut by characters, shrinking until each piece fits.
  const chunks: string[] = [];
  let rest = text;
  while (rest) {
    let size = Math.max(1, Math.floor(rest.length * maxTokens / count(rest)));
    while (size > 1 && count(rest.slice(0, size)) > maxTokens) size = Math.floor(size * 0.9);
    chunks.push(rest.slice(0, size));
    rest = rest.slice(size);
  }
  return chunks;
}
