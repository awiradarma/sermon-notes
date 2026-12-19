import { ExternalLink, Info } from 'lucide-react';
import type { ScriptureResult } from '../../lib/bibleApi';
import { toSafeHttpsUrl } from '../../lib/sanitize';

interface ScriptureFooterProps {
  scripture: Pick<
    ScriptureResult,
    'version' | 'copyright' | 'copyrightUrl' | 'fallback' | 'fallbackReason'
  >;
  compact?: boolean;
}

const DEFAULT_ESV_COPYRIGHT =
  'Scripture quotations are from the ESV® Bible (The Holy Bible, English Standard Version®), © 2001 by Crossway, a publishing ministry of Good News Publishers. Used by permission. All rights reserved.';

/**
 * Renders the ESV fallback notice (when applicable) and the translation
 * copyright footer required wherever Bible text is displayed.
 */
export function ScriptureFallbackBanner({
  fallback,
  fallbackReason,
}: {
  fallback?: boolean;
  fallbackReason?: string;
}) {
  if (!fallback) return null;
  return (
    <div
      role="status"
      data-testid="esv-fallback-notice"
      className="mb-3 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-800 dark:text-amber-300"
    >
      <Info className="w-3.5 h-3.5 shrink-0" />
      <span>{fallbackReason || 'ESV unavailable, showing WEB'}</span>
    </div>
  );
}

export function ScriptureCopyrightFooter({ scripture, compact = false }: ScriptureFooterProps) {
  const isEsv = scripture.version === 'ESV';
  const copyrightText = scripture.copyright || (isEsv ? DEFAULT_ESV_COPYRIGHT : '');
  const safeCopyrightUrl = toSafeHttpsUrl(
    scripture.copyrightUrl || (isEsv ? 'https://www.esv.org' : undefined),
  );

  if (!copyrightText && !safeCopyrightUrl) return null;

  return (
    <footer
      data-testid="scripture-copyright-footer"
      className={`border-t border-border/70 text-[11px] leading-relaxed text-muted-foreground ${
        compact ? 'mt-2.5 pt-2' : 'mt-4 pt-3'
      }`}
    >
      <span>{copyrightText}</span>
      {safeCopyrightUrl && (
        <>
          {' '}
          <a
            href={safeCopyrightUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 font-semibold text-primary hover:underline"
          >
            esv.org
            <ExternalLink className="w-2.5 h-2.5" />
          </a>
        </>
      )}
    </footer>
  );
}
