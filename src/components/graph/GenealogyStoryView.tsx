import { useMemo, useEffect } from 'react';
import { ChevronRight, Sparkles, GitBranch } from 'lucide-react';
import type { CuratedDataset, CuratedNode } from '../../lib/datasets';
import { GRAPH_COLORS } from './graphLayouts';

interface GenealogyStoryViewProps {
  dataset: CuratedDataset;
  selectedNodeId: string | null;
  searchQuery?: string;
  onSelectPerson: (node: CuratedNode) => void;
}

interface StorySection {
  id: string;
  roman: string;
  title: string;
  subtitle: string;
  generationCountLabel: string;
  startNote?: string;
  rows: Array<{
    level: number;
    genNumber: number;
    primary: CuratedNode;
    companions: CuratedNode[];
  }>;
}

function isNamedWomanInMatthew(node: CuratedNode): boolean {
  return node.highlight === 'named-woman' || node.id === 'mary';
}

function oneLineDescriptor(detail: string): string {
  const cleaned = detail.trim();
  if (!cleaned) return '';
  const firstClause = cleaned.split(/[;.]/)[0]?.trim();
  return firstClause || cleaned;
}

export function GenealogyStoryView({
  dataset,
  selectedNodeId,
  searchQuery = '',
  onSelectPerson,
}: GenealogyStoryViewProps) {
  const query = searchQuery.trim().toLowerCase();

  // Scroll focused/deep-linked card into view smoothly
  useEffect(() => {
    if (!selectedNodeId) return;
    const el = document.getElementById(`genealogy-card-${selectedNodeId}`);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [selectedNodeId]);

  const sections = useMemo<StorySection[]>(() => {
    const byLevel = new Map<number, CuratedNode[]>();
    for (const node of dataset.nodes) {
      const lvl = node.level ?? 0;
      const list = byLevel.get(lvl) || [];
      list.push(node);
      byLevel.set(lvl, list);
    }

    const buildRows = (minLevel: number, maxLevel: number, genOffset: number) => {
      const rows: StorySection['rows'] = [];
      for (let lvl = minLevel; lvl <= maxLevel; lvl++) {
        const list = byLevel.get(lvl);
        if (!list || list.length === 0) continue;
        // Primary lineage person first, named women / Luke's Nathan branch / Mary as companion cards right beneath
        const primary =
          list.find((n) => !isNamedWomanInMatthew(n) && n.id !== 'nathan') || list[0];
        const companions = list.filter((n) => n.id !== primary.id);
        rows.push({
          level: lvl,
          genNumber: lvl - minLevel + genOffset,
          primary,
          companions,
        });
      }
      return rows;
    };

    return [
      {
        id: 'section-1',
        roman: 'I',
        title: 'Abraham → David',
        subtitle: 'From covenant promise to Israel’s king',
        generationCountLabel: '14 generations',
        rows: buildRows(0, 13, 1),
      },
      {
        id: 'section-2',
        roman: 'II',
        title: 'Solomon → Exile',
        subtitle: 'The royal line through faithfulness, failure, and exile',
        generationCountLabel: '14 generations',
        rows: buildRows(14, 27, 1),
      },
      {
        id: 'section-3',
        roman: 'III',
        title: 'Exile → Christ',
        subtitle: 'Preserved in obscurity until the birth of the Messiah',
        generationCountLabel: '14 generations',
        startNote: 'Gen 1 · From Jeconiah after the Babylonian exile',
        // Matthew 1:17 counts Jeconiah (Exile) as #1, Shealtiel as #2 ... Jesus as #14
        rows: buildRows(28, 40, 2),
      },
    ];
  }, [dataset.nodes]);

  const matchesNode = (node: CuratedNode) =>
    !query ||
    node.name.toLowerCase().includes(query) ||
    node.detail.toLowerCase().includes(query) ||
    (node.era?.toLowerCase().includes(query) ?? false) ||
    node.verses.some((v) => v.toLowerCase().includes(query));

  const handleJumpSection = (sectionId: string) => {
    const el = document.getElementById(`genealogy-${sectionId}`);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const renderCard = (node: CuratedNode, isCompanion = false) => {
    const isSelected = selectedNodeId === node.id;
    const isMessiah = node.highlight === 'messiah' || node.id === 'jesus';
    const isNamedWoman = isNamedWomanInMatthew(node);
    const isLukeBranch = node.id === 'nathan';
    const matched = matchesNode(node);
    const descriptor = oneLineDescriptor(node.detail);

    if (isMessiah) {
      return (
        <button
          key={node.id}
          id={`genealogy-card-${node.id}`}
          type="button"
          onClick={() => onSelectPerson(node)}
          data-testid="genealogy-jesus-card"
          className={`w-full min-h-[84px] text-left rounded-2xl border-2 px-4 py-3.5 transition-all flex items-center justify-between gap-3 bg-gradient-to-br from-amber-500/20 via-amber-400/10 to-yellow-500/15 shadow-md active:scale-[0.99] ${
            isSelected
              ? 'border-amber-500 ring-2 ring-amber-400/60'
              : 'border-amber-500/80 hover:border-amber-500'
          } ${!matched ? 'opacity-25' : ''}`}
        >
          <div className="min-w-0 space-y-1">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-300">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>Messiah · Generation 14</span>
            </div>
            <p className="text-xl font-black text-foreground leading-tight">{node.name}</p>
            <p className="text-xs text-foreground/85 leading-snug line-clamp-2">{node.detail}</p>
          </div>
          <ChevronRight className="w-5 h-5 text-amber-600 dark:text-amber-300 shrink-0" />
        </button>
      );
    }

    return (
      <button
        key={node.id}
        id={`genealogy-card-${node.id}`}
        type="button"
        onClick={() => onSelectPerson(node)}
        className={`w-full min-h-[56px] text-left rounded-xl border px-3.5 py-2.5 transition-all flex items-center justify-between gap-2.5 active:scale-[0.99] ${
          isSelected
            ? 'border-primary ring-2 ring-primary/30 bg-primary/5 shadow-sm'
            : isNamedWoman
              ? 'border-pink-500/40 bg-pink-500/5 hover:border-pink-500/70'
              : isLukeBranch
                ? 'border-violet-500/40 bg-violet-500/5 hover:border-violet-500/70'
                : 'border-border bg-card hover:border-primary/50'
        } ${isCompanion ? 'ml-1.5' : ''} ${!matched ? 'opacity-25' : ''}`}
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-base font-bold text-foreground leading-tight">{node.name}</span>
            {isNamedWoman && (
              <>
                {' '}
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-pink-500/15 text-pink-700 dark:text-pink-300 shrink-0">
                  Named in Matthew 1
                </span>
              </>
            )}
            {isLukeBranch && (
              <>
                {' '}
                <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-500/15 text-violet-700 dark:text-violet-300 shrink-0">
                  <GitBranch className="w-2.5 h-2.5" /> Luke 3 branch
                </span>
              </>
            )}
          </div>
          {descriptor && (
            <p className="text-xs text-muted-foreground leading-snug line-clamp-1">{descriptor}</p>
          )}
        </div>
        <ChevronRight className="w-4 h-4 text-muted-foreground/70 shrink-0" />
      </button>
    );
  };

  return (
    <div
      data-testid="genealogy-story-view"
      className="flex-1 min-h-0 w-full h-full overflow-y-auto bg-background px-3 py-3 pb-24"
    >
      <div className="max-w-lg mx-auto space-y-5">
        {/* Intro + Quick Jump Section Chips */}
        <div className="space-y-2.5">
          <p className="text-xs text-muted-foreground leading-relaxed">
            Matthew 1 arranges Jesus&apos;s family tree into three movements of 14 generations. Tap any name to read Scripture and notes.
          </p>
          <div className="flex flex-wrap gap-1.5" role="navigation" aria-label="Genealogy sections">
            {sections.map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() => handleJumpSection(sec.id)}
                className="px-2.5 py-1.5 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted transition-colors"
              >
                {sec.roman}. {sec.title}
              </button>
            ))}
          </div>
        </div>

        {/* Three 14-Generation Story Sections with Left Progress Rail */}
        {sections.map((sec) => (
          <section
            key={sec.id}
            id={`genealogy-${sec.id}`}
            aria-label={`${sec.roman}. ${sec.title}`}
            className="space-y-3 scroll-mt-3"
          >
            {/* Section Header */}
            <div className="sticky top-0 z-10 -mx-1 px-2.5 py-2 rounded-xl bg-background/95 backdrop-blur-sm border border-border/80 shadow-xs flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold text-foreground tracking-tight">
                  {sec.roman}. {sec.title}
                </h3>
                <p className="text-[11px] text-muted-foreground truncate">{sec.subtitle}</p>
              </div>
              <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary text-[11px] font-bold shrink-0">
                {sec.generationCountLabel}
              </span>
            </div>

            {/* Left Progress Rail + Tappable Generation Cards */}
            <div className="relative pl-9 space-y-2.5">
              {/* Vertical rail line */}
              <div
                aria-hidden="true"
                className="absolute left-3 top-3 bottom-3 w-0.5 bg-border"
              />

              {sec.startNote && (
                <div className="relative flex items-center min-h-[28px]">
                  <span
                    aria-hidden="true"
                    className="absolute -left-9 w-6 h-6 rounded-full bg-muted border border-border text-[10px] font-bold text-muted-foreground flex items-center justify-center"
                  >
                    1
                  </span>
                  <p className="text-[11px] font-semibold text-muted-foreground pl-1">
                    {sec.startNote}
                  </p>
                </div>
              )}

              {sec.rows.map(({ level, genNumber, primary, companions }) => {
                const isMessiahRow = primary.highlight === 'messiah' || primary.id === 'jesus';
                const railColor = isMessiahRow
                  ? GRAPH_COLORS.messiah
                  : isNamedWomanInMatthew(primary)
                    ? GRAPH_COLORS.namedWoman
                    : GRAPH_COLORS.note;

                return (
                  <div key={level} className="relative space-y-2">
                    {/* Generation count badge on left progress rail */}
                    <span
                      aria-label={`Generation ${genNumber}`}
                      style={{ backgroundColor: railColor }}
                      className={`absolute -left-9 top-3.5 w-6 h-6 rounded-full text-white text-[10px] font-extrabold flex items-center justify-center shadow-xs ring-2 ring-background ${
                        isMessiahRow ? 'w-7 h-7 -left-[38px] ring-amber-200 dark:ring-amber-900' : ''
                      }`}
                    >
                      {genNumber}
                    </span>

                    {renderCard(primary, false)}
                    {companions.map((comp) => renderCard(comp, true))}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
