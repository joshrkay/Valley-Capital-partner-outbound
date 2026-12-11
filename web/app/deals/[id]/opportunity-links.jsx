// The two links from a deal to its opportunity review, and, when the deal differs from the loan's own reported place and kind (or the loan has several properties), one plain
// sentence saying the two pages can show different figures. Nothing at all when `link` is null. Server code; no import from ui.jsx so it can be rendered in a test.
import { collateralNote, submarketNote } from '../../../lib/deals-market.mjs';

export default function OpportunityLinks({ link }) {
  if (!link) return null;
  const note = collateralNote(link), subNote = submarketNote(link);
  return (
    <nav className="small" aria-label="This deal's opportunity review">
      <a href={link.reviewHref}>Collateral review</a> · <a href={link.qualifyHref}>Qualification and route</a>
      {note ? <p className="muted small">{note}</p> : null}
      {subNote ? <p className="muted small">{subNote}</p> : null}
    </nav>
  );
}
