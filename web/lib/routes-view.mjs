// Pure display helpers for the routes section (PRD E22). Every value comes from the stored record; nothing here adds a fact.
export const TYPE_LABEL = Object.freeze({ direct: 'Direct', counsel: 'Counsel', advisor: 'Advisor', board: 'Board', brand: 'Brand', forum: 'Forum' });

const bridgeText = (b) => (!b ? '–' : b.kind === 'membership' ? `${b.association} (${b.id})` : `${b.name} (${b.id})`);
// A brand's name can be over a hundred characters (the SBA's field lists several variants of one brand): the table shows the start, the whole name is kept.
export const BRAND_SHORT = 80;
const clip = (n) => (n.length <= BRAND_SHORT ? n : `${n.slice(0, BRAND_SHORT - 1).trimEnd()}…`);
const targetText = (t) => (t?.kind === 'brand' ? `${clip(t.name)}${t.parent && t.parent !== t.name ? ` (parent: ${t.parent})` : ''}` : t?.kind === 'candidates' ? (t.names?.length ? `Candidates: ${t.names.join(', ')}` : 'No one named yet') : t?.name ?? '–');

export function routeRow(r) {
  return { id: r.id, rank: r.rank ?? null, type: TYPE_LABEL[r.type] ?? r.type, target: targetText(r.target), bridge: bridgeText(r.bridge), targetFull: r.target?.kind === 'brand' ? (r.target.franchiseNames ?? []) : [], tier: r.tier, current: !!r.current, asOf: r.asOf ?? null, reasoning: r.reasoning };
}

// Each piece of evidence, with its link when it has one: findings (their URL), ledger events and county records (their link), and the
// network entries (no link: they are the firm's own records).
export function evidenceLinks(r) {
  const e = r.evidence ?? {};
  return [
    ...(e.findings ?? []).map((f) => ({ label: f.id, href: f.url ?? null, note: `${f.question}, ${f.sourceTier}${f.published ? `, ${f.published}` : ''}` })),
    ...(e.ledger ?? []).map((x) => ({ label: x.id, href: x.link ?? null, note: String(x.eventKind ?? '').replace(/_/g, ' ') })),
    ...(e.county ?? []).map((x) => ({ label: x.id, href: x.link ?? null, note: String(x.documentType ?? '').replace(/_/g, ' ') })),
    ...(e.census ?? []).map((x) => ({ label: `SBA 504 census, file as of ${x.asOf ?? 'an unknown date'}: ${x.hotels} hotel${x.hotels === 1 ? '' : 's'}`, href: null, note: 'first mortgages as approved' })),
    ...(e.network ?? []).map((id) => ({ label: `network ${id}`, href: null })),
  ].map(({ note, ...rest }) => (note ? { ...rest, note } : rest));
}
