// Outline tab (docs/ui-spec.md §2): section tree; clicking scrolls the PDF; method sections are marked.
import type { Document } from "../../lib/types/generated/document";
import { useReaderStore } from "./readerStore";

export function OutlineTab({ document }: { document: Document | null }) {
  const jumpTo = useReaderStore((s) => s.jumpTo);
  if (!document) return <p className="p-4 text-ink-3">No parsed document yet.</p>;
  const blocks = new Map(document.blocks.map((b) => [b.id, b]));

  // First located block of the section or, for a heading-only section, of its first sub-section.
  const where = (sectionId: string): { page: number; y: number } | null => {
    const s = document.sections.find((x) => x.id === sectionId);
    if (!s) return null;
    for (const id of s.block_ids) {
      const b = blocks.get(id);
      const page = b?.bbox?.page ?? b?.page;
      if (page != null) return { page, y: b?.bbox?.y0 ?? 0 };
    }
    const child = document.sections.find((x) => x.parent_id === s.id);
    return child ? where(child.id) : null;
  };

  return (
    <nav aria-label="Outline" className="p-4">
      <ul className="space-y-1">
        {document.sections.map((s) => {
          const target = where(s.id);
          return (
            <li key={s.id} style={{ paddingLeft: `${(s.level - 1) * 1.25}rem` }}>
              <button
                type="button"
                disabled={!target}
                className="text-left hover:underline disabled:text-ink-3 disabled:no-underline"
                onClick={() => target && jumpTo(target.page, target.y)}
              >
                {s.number ? `${s.number} ` : ""}
                {s.heading}
              </button>
              {s.role === "method" && <span className="chip ml-2">method</span>}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
