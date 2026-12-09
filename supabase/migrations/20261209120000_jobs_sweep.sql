-- The disclosure sweep (src/sweep.mjs, docs/research-agenda.md section 2.5) becomes a job the worker can run: sweep.run, one Perplexity Agent
-- API call per top-ranked bank, stored as sweeps/fdic-<CERT>.json (internal, for principals only). The documents table's path rule already
-- accepts that path, so only the job kinds change. The list holds every existing kind plus the new one. Contains no data.
alter table public.jobs drop constraint jobs_kind_check;
alter table public.jobs add constraint jobs_kind_check check (kind in ('sources.fdic', 'sources.edgar', 'sources.filings', 'sources.fdicsales', 'sources.enforcement', 'sources.mergerapps', 'loans.watch', 'score.run', 'triage.run', 'sweep.run', 'research.run', 'draft.run', 'call.prep', 'call.extract'));
