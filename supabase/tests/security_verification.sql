-- =============================================================================
-- Logbook PostgreSQL / Supabase Security Verification Script
-- Run against a PostgreSQL / Supabase database (inside a rolled-back transaction
-- or staging DB) to verify privilege lockdown, tenant isolation, FK behavior,
-- rate limiting, and hardened RPC input validation.
-- =============================================================================

begin;

-- 1. Verify internal helper functions are NOT executable by anon/authenticated/PUBLIC
do $$
declare
  v_fn text;
  v_private_fns text[] := array[
    'public.lb_hash_token(text)',
    'public.lb_is_valid_hex_color(text)',
    'public.lb_normalize_username(text)',
    'public.lb_normalize_tag(text)',
    'public.lb_default_tag_color(text)',
    'public.lb_hash_password(text)',
    'public.lb_verify_password(text, text)',
    'public.lb_check_rate_limit(text, text, integer, integer)',
    'public.lb_cleanup_expired_sessions(integer)',
    'public.lb_require_session(text)',
    'public.lb_require_active_session(text)',
    'public.lb_signup(text, text)',
    'public.lb_hydrate_log(uuid, uuid)',
    'public.lb_find_or_create_category(uuid, text)',
    'public.lb_sync_log_tags(uuid, uuid, text[])'
  ];
begin
  foreach v_fn in array v_private_fns loop
    if has_function_privilege('anon', v_fn, 'EXECUTE') then
      raise exception 'SECURITY_FAIL: anon has EXECUTE on internal function %', v_fn;
    end if;
    if has_function_privilege('authenticated', v_fn, 'EXECUTE') then
      raise exception 'SECURITY_FAIL: authenticated has EXECUTE on internal function %', v_fn;
    end if;
    if has_function_privilege('public', v_fn, 'EXECUTE') then
      raise exception 'SECURITY_FAIL: PUBLIC has EXECUTE on internal function %', v_fn;
    end if;
  end loop;
end $$;

-- 2. Verify schema CREATE is revoked and direct table privileges are denied
do $$
declare
  v_tbl text;
  v_tables text[] := array[
    'public.users',
    'public.sessions',
    'public.api_tokens',
    'public.categories',
    'public.tags',
    'public.logs',
    'public.log_tags',
    'public.lb_rate_limits'
  ];
begin
  if has_schema_privilege('anon', 'public', 'CREATE')
     or has_schema_privilege('authenticated', 'public', 'CREATE')
     or has_schema_privilege('public', 'public', 'CREATE') then
    raise exception 'SECURITY_FAIL: CREATE privilege on schema public is still granted';
  end if;

  foreach v_tbl in array v_tables loop
    if has_table_privilege('anon', v_tbl, 'SELECT')
       or has_table_privilege('authenticated', v_tbl, 'SELECT') then
      raise exception 'SECURITY_FAIL: Direct SELECT granted on %', v_tbl;
    end if;
  end loop;
end $$;

-- 3. Verify all public SECURITY DEFINER functions pin search_path to pg_catalog first
do $$
declare
  v_bad_count int;
begin
  select count(*) into v_bad_count
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname like 'lb_%'
    and p.prosecdef = true
    and (
      p.proconfig is null
      or not exists (
        select 1
        from unnest(p.proconfig) cfg
        where cfg like 'search_path=pg_catalog, public%'
      )
    );

  if v_bad_count > 0 then
    raise exception 'SECURITY_FAIL: % SECURITY DEFINER lb_* functions missing search_path starting with pg_catalog, public', v_bad_count;
  end if;
end $$;

-- 4. Functional & multi-tenant IDOR verification
do $$
declare
  v_alice jsonb;
  v_bob jsonb;
  v_alice_token text;
  v_bob_token text;
  v_alice_cat jsonb;
  v_alice_log jsonb;
  v_alice_cat_id uuid;
  v_alice_log_id uuid;
  v_import_res jsonb;
  v_api_token jsonb;
  v_webhook_res jsonb;
  v_cp_res jsonb;
  v_dup_failed boolean := false;
  v_idor_blocked boolean := false;
  v_old_session_blocked boolean := false;
  v_bad_webhook_blocked boolean := false;
  v_flood_blocked boolean := false;
  v_alice_id uuid;
  v_bob_id uuid;
  v_signup_disabled boolean := false;
  v_i int;
begin
  -- 4a. Public registration RPC is disabled
  begin
    perform public.lb_signup('blocked_public_user', 'Correct-Horse-Battery-1!');
  exception when others then
    if sqlerrm like 'PUBLIC_SIGNUP_DISABLED:%' then
      v_signup_disabled := true;
    end if;
  end;
  if not v_signup_disabled then
    raise exception 'SECURITY_FAIL: lb_signup is still enabled';
  end if;

  -- Seed independent test users manually (matching SQL Editor pattern)
  insert into public.users (username, password_hash, must_change_password)
  values ('sec_alice_01', public.lb_hash_password('Correct-Horse-Battery-1!'), false)
  returning id into v_alice_id;

  insert into public.users (username, password_hash, must_change_password)
  values ('sec_bob_01', public.lb_hash_password('Correct-Horse-Battery-2!'), false)
  returning id into v_bob_id;

  v_alice := public.lb_login('sec_alice_01', 'Correct-Horse-Battery-1!');
  v_bob := public.lb_login('sec_bob_01', 'Correct-Horse-Battery-2!');
  v_alice_token := v_alice->>'token';
  v_bob_token := v_bob->>'token';

  -- 4b. Case-insensitive username uniqueness rejects mixed-case duplicate
  begin
    insert into public.users (username, password_hash, must_change_password)
    values ('SEC_ALICE_01', public.lb_hash_password('Correct-Horse-Battery-3!'), false);
  exception when others then
    v_dup_failed := true;
  end;
  if not v_dup_failed then
    raise exception 'SECURITY_FAIL: Case-insensitive duplicate username was allowed';
  end if;

  -- 4c. Create category & log under Alice, then verify Bob cannot update/delete or attach it
  v_alice_cat := public.lb_create_category(v_alice_token, 'OpsVerify', '#3b82f6');
  v_alice_cat_id := (v_alice_cat->>'id')::uuid;
  v_alice_log := public.lb_create_log(v_alice_token, 'Alice private entry', v_alice_cat_id, array['ops', 'prod'], true, null);
  v_alice_log_id := (v_alice_log->>'id')::uuid;

  begin
    perform public.lb_create_log(v_bob_token, 'Bob cross-tenant category attempt', v_alice_cat_id, array[], false, null);
  exception when others then
    v_idor_blocked := true;
  end;
  if not v_idor_blocked then
    raise exception 'SECURITY_FAIL: Bob was able to attach Alice category';
  end if;

  if public.lb_delete_log(v_bob_token, v_alice_log_id) then
    raise exception 'SECURITY_FAIL: Bob was able to delete Alice log';
  end if;

  -- 4d. Non-empty category deletion succeeds and preserves log with NULL category_id
  if not public.lb_delete_category(v_alice_token, v_alice_cat_id) then
    raise exception 'FUNCTIONAL_FAIL: Deleting non-empty category returned false';
  end if;
  if exists (
    select 1 from public.logs where id = v_alice_log_id and category_id is not null
  ) then
    raise exception 'FUNCTIONAL_FAIL: Log category_id was not cleared on category deletion';
  end if;

  -- 4e. Import tolerates bad rows (invalid pinned / invalid created_at / non-array tags) without aborting valid rows
  v_import_res := public.lb_import_logs(
    v_alice_token,
    jsonb_build_array(
      jsonb_build_object('message', 'Valid imported entry', 'pinned', true, 'tags', jsonb_build_array('import')),
      jsonb_build_object('message', 'Bad pinned entry', 'pinned', 'definitely_not_bool'),
      jsonb_build_object('message', 'Bad timestamp entry', 'created_at', 'not-a-timestamp'),
      jsonb_build_object('message', 'Bad tags entry', 'tags', 'not-an-array')
    )
  );
  if (v_import_res->>'imported')::int <> 1 or (v_import_res->>'failed')::int <> 3 then
    raise exception 'FUNCTIONAL_FAIL: Unexpected import summary %', v_import_res;
  end if;

  -- 4f. Webhook valid token succeeds & invalid token fails
  v_api_token := public.lb_create_api_token(v_alice_token, 'ci-verify');
  v_webhook_res := public.lb_ingest_webhook(v_api_token->>'raw_token', 'Webhook ok', 'Deployment', array['ci'], false);
  if v_webhook_res->'log'->>'message' <> 'Webhook ok' then
    raise exception 'FUNCTIONAL_FAIL: Webhook ingestion failed';
  end if;

  begin
    perform public.lb_ingest_webhook('lbk_invalid_00000000000000000000000000', 'Should fail', 'Deployment', array[], false);
  exception when others then
    v_bad_webhook_blocked := true;
  end;
  if not v_bad_webhook_blocked then
    raise exception 'SECURITY_FAIL: Invalid webhook token was accepted';
  end if;

  -- 4g. Session rotation invalidates old session token after password change
  v_cp_res := public.lb_change_password(v_alice_token, 'Correct-Horse-Battery-1!', 'Rotated-Strong-Pass-9!');
  begin
    perform public.lb_me(v_alice_token);
  exception when others then
    v_old_session_blocked := true;
  end;
  if not v_old_session_blocked then
    raise exception 'SECURITY_FAIL: Old session remained valid after password change';
  end if;
  if (public.lb_me(v_cp_res->>'token')->>'username') <> 'sec_alice_01' then
    raise exception 'FUNCTIONAL_FAIL: Rotated session token failed lb_me';
  end if;

  -- 4h. DB-level login rate limit blocks burst > 12 within window
  for v_i in 1..15 loop
    begin
      perform public.lb_login('rate_limit_probe_user', 'Wrong-Password-Attempt-1!');
    exception when others then
      if sqlerrm like 'RATE_LIMITED:%' then
        v_flood_blocked := true;
        exit;
      end if;
    end;
  end loop;
  if not v_flood_blocked then
    raise exception 'SECURITY_FAIL: DB-level login rate limit did not trigger';
  end if;
end $$;

-- 5. Mandatory password change enforcement & SQL verification
do $$
declare
  v_manual_user_id uuid;
  v_login_res jsonb;
  v_me_res jsonb;
  v_cp_res jsonb;
  v_ws_res jsonb;
  v_token text;
  v_rotated_token text;
  v_blocked boolean := false;
  v_cat_blocked boolean := false;
  v_log_blocked boolean := false;
  v_export_blocked boolean := false;
  v_token_blocked boolean := false;
  v_wrong_pw_rejected boolean := false;
  v_logged_out_blocked boolean := false;
  v_old_token_blocked boolean := false;
  v_old_pw_blocked boolean := false;
begin
  -- 5a. Manual account creation with hashed temporary password and default categories
  insert into public.users (username, password_hash, must_change_password)
  values ('manual_verify_01', public.lb_hash_password('TempPass-01!'), true)
  returning id into v_manual_user_id;

  insert into public.categories (user_id, name, color) values
    (v_manual_user_id, 'General', '#3b82f6'),
    (v_manual_user_id, 'API', '#8b5cf6'),
    (v_manual_user_id, 'Notes', '#10b981')
  on conflict (user_id, name) do nothing;

  -- 5b. Login succeeds and reports must_change_password = true
  v_login_res := public.lb_login('manual_verify_01', 'TempPass-01!');
  if coalesce((v_login_res->'user'->>'must_change_password')::boolean, false) is not true then
    raise exception 'FUNCTIONAL_FAIL: lb_login did not return must_change_password = true';
  end if;
  v_token := v_login_res->>'token';

  -- 5c. Session validation (lb_me) still works and reports must_change_password = true
  v_me_res := public.lb_me(v_token);
  if coalesce((v_me_res->>'must_change_password')::boolean, false) is not true then
    raise exception 'FUNCTIONAL_FAIL: lb_me did not return must_change_password = true';
  end if;

  -- 5d. Direct calls to protected RPCs are rejected while must_change_password = true
  begin
    perform public.lb_get_workspace(v_token);
  exception when others then
    if sqlerrm like 'PASSWORD_CHANGE_REQUIRED:%' then v_blocked := true; end if;
  end;
  if not v_blocked then
    raise exception 'SECURITY_FAIL: lb_get_workspace was allowed while must_change_password = true';
  end if;

  begin
    perform public.lb_create_category(v_token, 'BypassCat', '#3b82f6');
  exception when others then
    if sqlerrm like 'PASSWORD_CHANGE_REQUIRED:%' then v_cat_blocked := true; end if;
  end;
  if not v_cat_blocked then
    raise exception 'SECURITY_FAIL: lb_create_category was allowed while must_change_password = true';
  end if;

  begin
    perform public.lb_create_log(v_token, 'Bypass log entry', null, array[]::text[], false, null);
  exception when others then
    if sqlerrm like 'PASSWORD_CHANGE_REQUIRED:%' then v_log_blocked := true; end if;
  end;
  if not v_log_blocked then
    raise exception 'SECURITY_FAIL: lb_create_log was allowed while must_change_password = true';
  end if;

  begin
    perform public.lb_export_logs(v_token);
  exception when others then
    if sqlerrm like 'PASSWORD_CHANGE_REQUIRED:%' then v_export_blocked := true; end if;
  end;
  if not v_export_blocked then
    raise exception 'SECURITY_FAIL: lb_export_logs was allowed while must_change_password = true';
  end if;

  begin
    perform public.lb_list_api_tokens(v_token);
  exception when others then
    if sqlerrm like 'PASSWORD_CHANGE_REQUIRED:%' then v_token_blocked := true; end if;
  end;
  if not v_token_blocked then
    raise exception 'SECURITY_FAIL: lb_list_api_tokens was allowed while must_change_password = true';
  end if;

  -- 5e. Incorrect current password does NOT change password or reset must_change_password
  begin
    perform public.lb_change_password(v_token, 'Wrong-Current-Pass', 'New-Strong-Pass-99!');
  exception when others then
    v_wrong_pw_rejected := true;
  end;
  if not v_wrong_pw_rejected then
    raise exception 'SECURITY_FAIL: Wrong current password was accepted by lb_change_password';
  end if;
  if not exists (
    select 1 from public.users where id = v_manual_user_id and must_change_password = true
  ) then
    raise exception 'SECURITY_FAIL: must_change_password was cleared after failed password change';
  end if;

  -- 5f. Logout works even while must_change_password = true and invalidates that session
  if not public.lb_logout(v_token) then
    raise exception 'FUNCTIONAL_FAIL: lb_logout failed while must_change_password = true';
  end if;
  begin
    perform public.lb_me(v_token);
  exception when others then
    v_logged_out_blocked := true;
  end;
  if not v_logged_out_blocked then
    raise exception 'SECURITY_FAIL: Logged out session remained valid';
  end if;

  -- 5g. Re-login with temporary password still requires password change
  v_login_res := public.lb_login('manual_verify_01', 'TempPass-01!');
  if coalesce((v_login_res->'user'->>'must_change_password')::boolean, false) is not true then
    raise exception 'SECURITY_FAIL: must_change_password did not persist across re-login';
  end if;
  v_token := v_login_res->>'token';

  -- 5h. Valid password change atomically updates password_hash, sets must_change_password = false, and rotates session
  v_cp_res := public.lb_change_password(v_token, 'TempPass-01!', 'Final-Strong-Pass-42!');
  if coalesce((v_cp_res->>'ok')::boolean, false) is not true
     or coalesce((v_cp_res->'user'->>'must_change_password')::boolean, true) is not false then
    raise exception 'FUNCTIONAL_FAIL: Unexpected lb_change_password response %', v_cp_res;
  end if;
  v_rotated_token := v_cp_res->>'token';

  begin
    perform public.lb_me(v_token);
  exception when others then
    v_old_token_blocked := true;
  end;
  if not v_old_token_blocked then
    raise exception 'SECURITY_FAIL: Pre-change token remained valid after mandatory password change';
  end if;

  -- 5i. Workspace access and default categories are unlocked after password change
  v_me_res := public.lb_me(v_rotated_token);
  if coalesce((v_me_res->>'must_change_password')::boolean, true) is not false then
    raise exception 'FUNCTIONAL_FAIL: lb_me still reported must_change_password = true after change';
  end if;
  v_ws_res := public.lb_get_workspace(v_rotated_token);
  if jsonb_array_length(v_ws_res->'categories') <> 3 then
    raise exception 'FUNCTIONAL_FAIL: Expected 3 default categories, got %', v_ws_res->'categories';
  end if;

  -- 5j. Temporary password no longer works after change, new password logs in normally
  begin
    perform public.lb_login('manual_verify_01', 'TempPass-01!');
  exception when others then
    v_old_pw_blocked := true;
  end;
  if not v_old_pw_blocked then
    raise exception 'SECURITY_FAIL: Temporary password still accepted after change';
  end if;

  v_login_res := public.lb_login('manual_verify_01', 'Final-Strong-Pass-42!');
  if coalesce((v_login_res->'user'->>'must_change_password')::boolean, true) is not false then
    raise exception 'FUNCTIONAL_FAIL: Subsequent login still flagged must_change_password';
  end if;
end $$;

rollback;
