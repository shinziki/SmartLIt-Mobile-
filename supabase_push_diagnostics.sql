-- ==============================================================================
-- SmartAthlete: Why aren't push notifications arriving? (read-only checks)
-- Run in the Supabase SQL Editor. Each query is independent: run them one by one
-- (select a query, then Run) and look at the result.
-- ==============================================================================

-- 1. Which phones are registered, and as what?
--    athlete_id set   -> gets "new session" pushes
--    coach_id set     -> gets coach live alerts
--    No rows / no recent updated_at -> the app couldn't get a push token or save it
SELECT platform, athlete_id, coach_id, updated_at,
       left(token, 30) || '…' AS token
FROM public.tbl_push_tokens
ORDER BY updated_at DESC;

-- 2. Is the "new session" trigger installed? (expect one row: trg_notify_new_session)
SELECT tgname, tgenabled
FROM pg_trigger
WHERE tgrelid = 'public.tbl_sessions'::regclass AND NOT tgisinternal;

-- 3. What did Expo answer the last times the database sent pushes?
--    status_code 200 with "status":"ok"                -> Expo accepted it (see 4)
--    "InvalidCredentials" / "FCM" / "Unable to retrieve" -> the Firebase key on Expo is
--        missing or wrong: run `eas credentials` (Android -> Google Service Account ->
--        FCM V1) and upload the service-account JSON from Firebase
--    "DeviceNotRegistered"  -> that phone reinstalled the app; it re-registers on next open
--    No rows at all         -> no push was sent: query 1 is empty, or the trigger is missing
SELECT created, status_code, left(content::text, 400) AS answer, error_msg
FROM net._http_response
ORDER BY created DESC
LIMIT 15;

-- 4. Is pg_net working at all? (expect the extension listed)
SELECT extname, extversion FROM pg_extension WHERE extname = 'pg_net';

-- 5. Send a test push right now to every athlete phone (close the app first).
--    Then run query 3 again: "status":"ok" means Expo + Firebase accepted it, so if the
--    phone shows nothing, the phone itself is holding it back (see the phone checklist).
--    One request per phone: Expo rejects a request that mixes phones from different Expo
--    projects (PUSH_TOO_MANY_EXPERIENCE_IDS), e.g. after switching Expo accounts.
SELECT left(token, 30) || '…' AS token, net.http_post(
  url := 'https://exp.host/--/api/v2/push/send',
  body := jsonb_build_array(jsonb_build_object(
      'to', token,
      'title', 'Test notification',
      'body', 'If you see this, push notifications work.',
      'sound', 'default',
      'priority', 'high',
      'channelId', 'session-alerts'
  )),
  headers := jsonb_build_object('Content-Type', 'application/json', 'Accept', 'application/json')
) AS request_id
FROM public.tbl_push_tokens WHERE athlete_id IS NOT NULL;

-- 6. Remove phones registered by an old build (another Expo account / project). Query 3
--    names each token's project ("@account/mobile"); delete those of the old account.
--    The phone registers again with the new build the next time the app opens.
--      DELETE FROM public.tbl_push_tokens WHERE token = 'ExponentPushToken[...]';

-- 7. Is the "your session is starting" job installed and running? (supabase_session_start_push.sql)
--    Expect one job 'sa-session-start-push' and recent runs with status 'succeeded'.
--    No job -> run supabase_session_start_push.sql. Runs 'failed' -> see return_message.
SELECT jobname, schedule, active FROM cron.job WHERE jobname = 'sa-session-start-push';
SELECT status, left(return_message, 200) AS message, start_time
FROM cron.job_run_details
WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'sa-session-start-push')
ORDER BY start_time DESC
LIMIT 10;

-- 8. Start-time pushes sent per session (soon / start / nudge). Nothing for today's sessions
--    while the job runs -> the session times didn't parse (check SA_TZ and the stored times).
SELECT session_id, kind, sent_at FROM public.tbl_session_start_pushes ORDER BY sent_at DESC LIMIT 20;

-- 9. Coach live alerts: is the trigger installed? (expect trg_notify_coach_progress)
SELECT tgname, tgenabled
FROM pg_trigger
WHERE tgrelid = 'public.tbl_session_progress'::regclass AND NOT tgisinternal;
