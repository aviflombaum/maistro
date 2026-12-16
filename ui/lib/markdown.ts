import DOMPurify from "dompurify";
import { marked } from "marked";

marked.setOptions({
  gfm: true,
  breaks: true,
});

export function renderMarkdown(source: string): string {
  if (!source) return "";
  const rawHtml = marked.parse(source, { async: false });
  return DOMPurify.sanitize(typeof rawHtml === "string" ? rawHtml : "", {
    USE_PROFILES: { html: true },
  });
}
