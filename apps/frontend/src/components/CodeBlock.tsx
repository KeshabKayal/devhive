import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Check, Copy, FileCode2 } from 'lucide-react';
import { tokenize as tokenizeTs } from 'sugar-high/lang/typescript';
import { SugarHigh } from 'sugar-high/core';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { languageFor } from '../lib/logModel';

/** One line per entry, each a list of [tokenType, text]. */
function highlightLines(code: string, lang: 'typescript' | 'plain'): Array<Array<[string, string]>> {
  if (lang === 'plain') return code.split('\n').map((l) => [['identifier', l]]);
  const lines: Array<Array<[string, string]>> = [[]];
  for (const [type, value] of tokenizeTs(code, {})) {
    const name = SugarHigh.TokenTypes[type] ?? 'identifier';
    const parts = value.split('\n');
    parts.forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part) lines[lines.length - 1].push([name, part]);
    });
  }
  return lines;
}

const REVEAL_MS_PER_LINE = 22;

/**
 * Generated file with a filename header. When `reveal` is set the lines
 * appear one by one (skippable); all lines are laid out from the start, so
 * the reveal never moves anything below the block.
 */
export function CodeBlock({ file, lines, omitted, reveal }: { file: string | null; lines: string[]; omitted: number; reveal: boolean }) {
  const reduced = useReducedMotion();
  const lang = languageFor(file);
  const code = lines.join('\n');
  const tokens = useMemo(() => highlightLines(code, lang), [code, lang]);
  const animate = reveal && !reduced;
  const [shown, setShown] = useState(animate ? 0 : Number.POSITIVE_INFINITY);
  const [copied, setCopied] = useState(false);
  const revealing = shown < tokens.length;

  useEffect(() => {
    if (!revealing) return;
    const t = window.setTimeout(() => setShown((n) => n + 1), REVEAL_MS_PER_LINE);
    return () => window.clearTimeout(t);
  }, [revealing, shown]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: nothing to do */
    }
  };

  return (
    <figure className="code">
      <figcaption className="code-head">
        <FileCode2 size={14} aria-hidden="true" />
        <span className="code-file">{file ?? 'Generated file'}</span>
        <span className="code-meta">
          {tokens.length} {tokens.length === 1 ? 'line' : 'lines'}
          {omitted > 0 && ` shown, ${omitted} more on GitHub`}
        </span>
        <span className="code-actions">
          {revealing ? (
            <button type="button" className="btn-text" onClick={() => setShown(Number.POSITIVE_INFINITY)}>
              Skip
            </button>
          ) : (
            <button type="button" className="btn-text" onClick={copy} aria-label={copied ? 'Copied' : 'Copy code'}>
              {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          )}
        </span>
      </figcaption>
      <pre className="code-body" aria-busy={revealing}>
        <code>
          {tokens.map((line, i) => (
            <span key={i} className={`code-line${i < shown ? '' : ' pending'}`}>
              {line.length === 0
                ? '\u200b'
                : line.map(([type, text], j): ReactNode => (
                    <span key={j} className={`tk-${type}`}>
                      {text}
                    </span>
                  ))}
            </span>
          ))}
        </code>
      </pre>
    </figure>
  );
}
