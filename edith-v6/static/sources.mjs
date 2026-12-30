// Reads Google Search grounding from a Gemini message. Everything here came from
// the web, so only http(s) links are kept and text is never treated as HTML.
export function readGrounding(meta) {
  const sources = [];
  for (const chunk of Array.isArray(meta?.groundingChunks) ? meta.groundingChunks : []) {
    const uri = chunk?.web?.uri;
    if (typeof uri !== "string") continue;
    let url; try { url = new URL(uri); } catch { continue; }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    const title = typeof chunk.web.title === "string" ? chunk.web.title.trim() : "";
    sources.push({url: url.href, title: title || url.hostname});
  }
  const html = meta?.searchEntryPoint?.renderedContent;
  return {sources, suggestions: typeof html === "string" && html.trim() ? [html] : []};
}
export function mergeGrounding(a, b) {
  // Metadata can arrive in several messages, repeating what was already sent.
  const sources = [...a.sources];
  for (const s of b.sources) if (!sources.some(x => x.url === s.url)) sources.push(s);
  return {sources, suggestions: [...new Set([...a.suggestions, ...b.suggestions])]};
}
