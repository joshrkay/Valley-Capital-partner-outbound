-- The people directory (src/people.mjs, docs/people-directory.md) becomes a job the worker can run: people.build, with { "bank": "fdic:<CERT>" }
-- (one bank) or no parameters (every bank that has an account). Internal, for principals only; its result holds counts only. The documents
-- table's path rule (platform_foundation: letters, digits, _ . / -, no "..", no .jsonl) already accepts the directory's paths under people/, so only
-- the job kinds change. The list holds every existing kind plus the new one. Contains no data.
alter table public.jobs drop constraint jobs_kind_check;
alter table public.jobs add constraint jobs_kind_check check (kind in ('sources.fdic', 'sources.edgar', 'sources.filings', 'sources.fdicsales', 'sources.sba504', 'sources.enforcement', 'sources.mergerapps', 'loans.watch', 'score.run', 'triage.run', 'sweep.run', 'research.run', 'draft.run', 'call.prep', 'call.extract', 'people.build'));
