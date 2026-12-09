-- SBA 504 first mortgages (src/sources/sba504.mjs, docs/sba-504.md) becomes a job the worker can run: sources.sba504, with no parameters (the
-- standing view, refreshed) or with filters and a name (an ad hoc search, stored as sba504/searches/<name>.json). Both are internal, for
-- principals only. The documents table's path rule already accepts sba504/ paths, and sba504/changes.jsonl is a log path, so only the job kinds
-- change. The list holds every existing kind plus the new one. Contains no data.
alter table public.jobs drop constraint jobs_kind_check;
alter table public.jobs add constraint jobs_kind_check check (kind in ('sources.fdic', 'sources.edgar', 'sources.filings', 'sources.fdicsales', 'sources.sba504', 'sources.enforcement', 'sources.mergerapps', 'loans.watch', 'score.run', 'triage.run', 'sweep.run', 'research.run', 'draft.run', 'call.prep', 'call.extract'));
