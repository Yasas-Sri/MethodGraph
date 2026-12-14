import type { Parser } from "../../lib/backend/Backend";
import type { Document } from "../../lib/types/generated/document";
import type { JobState } from "../jobs/useJob";

const NAMES: Record<Parser, string> = { docling: "Docling", pymupdf: "PyMuPDF" };
const other = (p: Parser): Parser => (p === "docling" ? "pymupdf" : "docling");

function failureText(job: JobState): string {
  if (job.status === "cancelled") return "Parsing was cancelled.";
  switch (job.error?.code) {
    case "pdf_no_text":
      return "This PDF has no text layer (it is scanned images). OCR isn't supported yet; you can still build the graph manually.";
    case "pdf_encrypted":
      return "This PDF is password-protected, so it can't be parsed.";
    default:
      return `Parsing failed: ${job.error?.message ?? "unknown error"}`;
  }
}

/** ui-spec §10: while parsing, the outline is a skeleton with progress; failures offer a retry. */
export function ParseStatus({
  job,
  parser,
  onRetry,
  onCancel,
}: {
  job: JobState | null;
  parser: Parser;
  onRetry: (p: Parser) => void;
  onCancel: () => void;
}) {
  if (job && (job.status === "failed" || job.status === "cancelled")) {
    return (
      <section aria-label="Parsing failed" className="space-y-3 p-4">
        <p role="alert" className="text-danger">
          {failureText(job)}
        </p>
        <div className="flex gap-2">
          <button type="button" className="btn" onClick={() => onRetry(parser)}>
            Try again
          </button>
          <button type="button" className="btn" onClick={() => onRetry(other(parser))}>
            Try {NAMES[other(parser)]}
          </button>
        </div>
      </section>
    );
  }
  const p = job?.progress;
  return (
    <section aria-label="Parsing" aria-busy="true" className="space-y-3 p-4">
      <div className="flex items-center gap-3">
        <span>
          Parsing with {NAMES[parser]}… {p?.message ?? "starting"}
        </span>
        <progress
          className="h-2 flex-1"
          aria-label="Parse progress"
          max={p?.total ?? undefined}
          value={p?.total ? p.current : undefined}
        />
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <ul className="space-y-2" aria-hidden="true">
        {[60, 45, 70, 40, 55, 65].map((w, i) => (
          <li
            key={i}
            className="h-3 animate-pulse rounded bg-line"
            style={{ width: `${w}%`, marginLeft: i % 3 ? "1.25rem" : 0 }}
          />
        ))}
      </ul>
    </section>
  );
}

/** Parser warnings under the outline; before any graph exists, the other parser can be tried. */
export function ParseWarnings({
  document,
  canReparse,
  onReparse,
}: {
  document: Document;
  canReparse: boolean;
  onReparse: (p: Parser) => void;
}) {
  const used: Parser = document.parser.name === "pymupdf" ? "pymupdf" : "docling";
  if (document.warnings.length === 0 && !canReparse) return null;
  return (
    <section aria-label="Parser warnings" className="border-t p-4">
      {document.warnings.length > 0 && (
        <ul className="mb-2 list-disc space-y-1 pl-5 text-warn">
          {document.warnings.map((w, i) => (
            <li key={i}>
              {w.message}
              {w.page != null && ` (page ${w.page})`}
            </li>
          ))}
        </ul>
      )}
      {canReparse && (
        <button type="button" className="btn" onClick={() => onReparse(other(used))}>
          Parse again with {NAMES[other(used)]}
        </button>
      )}
    </section>
  );
}
