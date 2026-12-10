-- The Census area tables (src/sources/area.mjs, docs/area.md) become a job the worker can run: sources.area, with { "force": true } to pull again although the stored
-- vintage is the current one. Internal; its result holds counts only and never the key. The documents table's path rule (platform_foundation: letters, digits, _ . / -,
-- no "..", no .jsonl) already accepts the area/ paths, so only the job kinds change. The list holds every existing kind plus the new one. Contains no data. It is
-- applied by hand by the owner, and the repository variable AREA_ENABLED is set only after it: until then the database refuses the kind.
alter table public.jobs drop constraint jobs_kind_check;
alter table public.jobs add constraint jobs_kind_check check (kind in ('sources.fdic', 'sources.edgar', 'sources.filings', 'sources.fdicsales', 'sources.sba504', 'sources.enforcement', 'sources.mergerapps', 'loans.watch', 'score.run', 'triage.run', 'sweep.run', 'research.run', 'draft.run', 'call.prep', 'call.extract', 'people.build', 'sources.area'));
