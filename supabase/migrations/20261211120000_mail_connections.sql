-- Gmail connections (phase B2): where a principal's own Gmail connection is kept, so they can press Send on one approved email.
-- The refresh token is stored ENCRYPTED (AES-256-GCM, done by the web app with its MAIL_TOKEN_KEY; the database never sees the key or the
-- plain token). The principal's email is the additional authenticated data, so a row copied to another principal cannot be opened.
--
-- Access: both tables have row-level security ON with NO policy, and every grant is taken from anon and authenticated, so only the service
-- role could read them directly (the web app never holds that key). The web app reaches them through the narrow functions below. Each one:
--   * runs as its owner (security definer, search_path = public, like is_principal and flush_uow),
--   * first requires an ACTIVE principal and otherwise raises,
--   * keys only off public.caller_email(): it takes no principal or email parameter, so it can never read or write another principal's row,
--   * is executable by `authenticated` alone (not public, not anon).
-- mail_conn_get() returns the sealed token only for the caller's own, unrevoked row.

create table public.mail_connections (
  principal text primary key references public.principals (email) on delete cascade,
  google_email text not null check (google_email = lower(google_email) and char_length(google_email) between 3 and 320),
  scope text not null check (char_length(scope) between 1 and 320),
  token_ct bytea not null check (octet_length(token_ct) between 1 and 4096),
  token_iv bytea not null check (octet_length(token_iv) = 12),
  token_tag bytea not null check (octet_length(token_tag) = 16),
  key_version integer not null check (key_version between 1 and 1000),
  connected_at timestamptz not null default now(),
  revoked_at timestamptz
);

-- One live sign-in attempt per principal. Only the SHA-256 of the state is stored. The verifier and nonce are one-time values.
create table public.mail_oauth_states (
  principal text primary key references public.principals (email) on delete cascade,
  state_hash text not null check (state_hash ~ '^[0-9a-f]{64}$'),
  verifier text not null check (char_length(verifier) between 43 and 128),
  nonce text not null check (char_length(nonce) between 16 and 128),
  expires_at timestamptz not null,
  spent_at timestamptz
);

alter table public.mail_connections enable row level security;
alter table public.mail_oauth_states enable row level security;
revoke all on public.mail_connections, public.mail_oauth_states from anon, authenticated;

-- ---- Connection ---------------------------------------------------------------------------------------------------------------------
-- The sealed token arrives as base64 text and is decoded here, so the sizes can be checked on the bytes. There is NO address parameter: the
-- Google account's address stored is the caller's own (caller_email()), which the web app has already required the Google account to match,
-- so a caller cannot store any other address.
create function public.mail_conn_put(p_scope text, p_ct text, p_iv text, p_tag text, p_key_version integer) returns void
language plpgsql security definer set search_path = public as $$
declare
  me text; ct bytea; iv bytea; tag bytea;
begin
  if not public.is_principal() then
    raise exception 'Not allowed: only an active principal may connect a mailbox.' using errcode = '42501';
  end if;
  me := public.caller_email();
  if p_scope is null or char_length(p_scope) not between 1 and 320
     or p_ct is null or char_length(p_ct) > 6000 or p_iv is null or char_length(p_iv) > 64 or p_tag is null or char_length(p_tag) > 64
     or p_key_version is null or p_key_version not between 1 and 1000 then
    raise exception 'Invalid connection.' using errcode = '22023';
  end if;
  ct := decode(p_ct, 'base64'); iv := decode(p_iv, 'base64'); tag := decode(p_tag, 'base64');
  if octet_length(ct) not between 1 and 4096 or octet_length(iv) <> 12 or octet_length(tag) <> 16 then
    raise exception 'Invalid connection.' using errcode = '22023';
  end if;
  insert into public.mail_connections (principal, google_email, scope, token_ct, token_iv, token_tag, key_version, connected_at, revoked_at)
  values (me, me, p_scope, ct, iv, tag, p_key_version, now(), null)
  on conflict (principal) do update set google_email = excluded.google_email, scope = excluded.scope, token_ct = excluded.token_ct,
    token_iv = excluded.token_iv, token_tag = excluded.token_tag, key_version = excluded.key_version, connected_at = excluded.connected_at,
    revoked_at = null;
end $$;

-- The caller's own, unrevoked row with its sealed token (base64), or no row.
create function public.mail_conn_get() returns table (google_email text, scope text, ct text, iv text, tag text, key_version integer)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_principal() then
    raise exception 'Not allowed: only an active principal may read a connection.' using errcode = '42501';
  end if;
  return query select c.google_email, c.scope, encode(c.token_ct, 'base64'), encode(c.token_iv, 'base64'), encode(c.token_tag, 'base64'), c.key_version
    from public.mail_connections c where c.principal = public.caller_email() and c.revoked_at is null;
end $$;

-- Whether the caller is connected, for the Mail page. Never returns the token.
create function public.mail_conn_status() returns table (connected_at timestamptz, revoked_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_principal() then
    raise exception 'Not allowed: only an active principal may read a connection.' using errcode = '42501';
  end if;
  return query select c.connected_at, c.revoked_at from public.mail_connections c where c.principal = public.caller_email();
end $$;

-- Google said the grant is no longer valid: mark the caller's row revoked. The sealed token stays until a disconnect or a new connection.
create function public.mail_conn_revoke() returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_principal() then
    raise exception 'Not allowed: only an active principal may change a connection.' using errcode = '42501';
  end if;
  update public.mail_connections set revoked_at = coalesce(revoked_at, now()) where principal = public.caller_email();
end $$;

-- Disconnect: the caller's row is deleted, sealed token and all.
create function public.mail_conn_wipe() returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_principal() then
    raise exception 'Not allowed: only an active principal may change a connection.' using errcode = '42501';
  end if;
  delete from public.mail_connections where principal = public.caller_email();
end $$;

-- ---- The sign-in attempt ---------------------------------------------------------------------------------------------------------
-- put: the caller's earlier and expired attempts are deleted first, so a principal has at most one live state. It lives ten minutes.
create function public.mail_state_put(p_hash text, p_verifier text, p_nonce text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_principal() then
    raise exception 'Not allowed: only an active principal may start a connection.' using errcode = '42501';
  end if;
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' or p_verifier is null or char_length(p_verifier) not between 43 and 128
     or p_nonce is null or char_length(p_nonce) not between 16 and 128 then
    raise exception 'Invalid attempt.' using errcode = '22023';
  end if;
  delete from public.mail_oauth_states where principal = public.caller_email() or expires_at < now();
  insert into public.mail_oauth_states (principal, state_hash, verifier, nonce, expires_at)
  values (public.caller_email(), p_hash, p_verifier, p_nonce, now() + interval '10 minutes');
end $$;

-- take: ONE atomic update that spends the caller's attempt if it is unspent, unexpired and matches. No row back means no such attempt.
create function public.mail_state_take(p_hash text) returns table (state_hash text, verifier text, nonce text)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_principal() then
    raise exception 'Not allowed: only an active principal may finish a connection.' using errcode = '42501';
  end if;
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then return; end if;
  return query update public.mail_oauth_states s set spent_at = now()
    where s.principal = public.caller_email() and s.state_hash = p_hash and s.spent_at is null and s.expires_at > now()
    returning s.state_hash, s.verifier, s.nonce;
end $$;

-- Functions are executable by PUBLIC by default, and Supabase also grants every new function to anon, authenticated and service_role.
revoke all on function public.mail_conn_put(text, text, text, text, integer), public.mail_conn_get(), public.mail_conn_status(),
  public.mail_conn_revoke(), public.mail_conn_wipe(), public.mail_state_put(text, text, text), public.mail_state_take(text)
  from public, anon, authenticated, service_role;
grant execute on function public.mail_conn_put(text, text, text, text, integer), public.mail_conn_get(), public.mail_conn_status(),
  public.mail_conn_revoke(), public.mail_conn_wipe(), public.mail_state_put(text, text, text), public.mail_state_take(text)
  to authenticated;

notify pgrst, 'reload schema';
