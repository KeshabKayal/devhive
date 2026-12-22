import { useMemo } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';

// Links in model output open in a new tab and never get the opener.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer nofollow');
  }
});

/**
 * Review or documentation text from the model, rendered as Markdown.
 * The text is untrusted (it can echo PR content), so the HTML is sanitized:
 * no scripts, event handlers, styles, forms or images.
 */
export default function Markdown({ text }: { text: string }) {
  const html = useMemo(() => {
    // The API echoes model output without blank lines, so keep single line breaks.
    const raw = marked.parse(text, { gfm: true, breaks: true, async: false });
    return DOMPurify.sanitize(raw, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['img', 'style', 'form', 'input', 'button', 'iframe', 'svg', 'math'],
      FORBID_ATTR: ['style', 'class', 'id'],
    });
  }, [text]);
  return <div className="prose" dangerouslySetInnerHTML={{ __html: html }} />;
}
