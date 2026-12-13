-- ─────────────────────────────────────────────────────────────────────────
--  מחיקה אוטומטית של צילומי דיבאג אחרי 48 שעות        13.12.2026
--
--      "למחוק אוטומטי צילומים אחרי 48 שעות"
--
--  זה לא קובץ סכימה. הוא נקרא בכוונה בלי מספר גרסה, כי הרצת הבדיקות מחילה
--  רק קבצים בתבנית social-schema-vN.sql — ושלוש התוספות כאן (pg_cron,
--  pg_net, Vault) לא קיימות ב-Postgres מקומי, ולכן היו מפילות כל בדיקת מסד
--  בפרויקט. הקובץ הזה הוא תיעוד של מה שרץ על הייצור, ודרך לשחזר אותו
--  בפרויקט חדש.
--
--  ─── למה בכלל צריך פונקציית קצה ולא פשוט DELETE ──────────────────────
--
--  כי מחיקת שורות מ-storage.objects ב-SQL לא מוחקת את הקובץ. היא משאירה
--  אותו יתום באחסון, לא משחררת שטח — וממשיכים לשלם עליו. זו אזהרה מפורשת
--  בתיעוד של Supabase ("Deleting objects should always be done via the
--  Storage API and NOT via a SQL query"). אין ב-Supabase מנגנון תפוגה
--  אוטומטי לקבצים, אז מישהו חייב לקרוא ל-remove().
--
--  ─── ולמה לא העובד שעל המחשב ────────────────────────────────────────
--
--  כי worker/timed-fetch.ts פוטר כל בקשה ל-/storage/v1/ מתקרת 60 השניות של
--  העובד, ול-remove() בגרסת storage-js הזאת אין בכלל פרמטר של השהיה. סוקט
--  תקוע במחיקה בתוך tick() היה מקפיא את לולאת הפרסום לנצח, עם נורה ירוקה
--  "מחובר" על לוח הבקרה — ו-try/catch לא תופס הבטחה שלא נפתרת לעולם.
--  לכן הניקוי רץ בתוך Supabase, ולא נוגע במנגנון הפרסום בשום נקודה.
--
--  ─── השרשרת, מקצה לקצה ──────────────────────────────────────────────
--
--    pg_cron (כל שעה, בדקה 17)
--      → public.anx_purge_debug_tick()   — קורא את הסודות מ-Vault
--        → pg_net  net.http_post(...)    — אסינכרוני, לא חוסם כלום
--          → פונקציית הקצה anx-purge-debug
--            → public.anx_expired_debug_shots(lim)  — קריאה בלבד, שמות
--              → storage.remove()                  — הבתים עצמם
--
--  כל שעה ולא פעם בלילה: ככה צילום נמחק לכל היותר שעה אחרי שמלאו לו 48
--  שעות במקום עד יממה אחריהן, והעבודה בכל ריצה נשארת קטנה וחסומה במקום
--  להצטבר לאלפי מחיקות בבת אחת.
-- ─────────────────────────────────────────────────────────────────────────

-- ── 1 · התוספות ─────────────────────────────────────────────────────────
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

create extension if not exists pg_net;   -- יוצר סכימה משלו בשם net

-- ── 2 · הסודות ב-Vault ───────────────────────────────────────────────────
--
-- לא בקוד ולא בהגדרת העבודה: כל מי שרואה את cron.job היה רואה את הטוקן.
-- שלושת הערכים נכנסים ידנית פעם אחת, ואינם נשמרים בגיט בכוונה.
--
--   anx_purge_debug_url    https://<PROJECT-REF>.supabase.co/functions/v1/anx-purge-debug
--   anx_purge_debug_token  הטוקן שפונקציית הקצה דורשת בכותרת x-anx-purge
--   anx_purge_debug_jwt    מפתח anon (ציבורי) — רק כדי לעבור את verify_jwt
--
-- החליפו את שלושת ה-<<...>> והריצו:
--
--   do $$
--   declare r record;
--   begin
--     for r in select * from (values
--         ('anx_purge_debug_url',   '<<URL>>',   'כתובת פונקציית ניקוי צילומי הדיבאג'),
--         ('anx_purge_debug_token', '<<TOKEN>>', 'הטוקן הפנימי של פונקציית הניקוי'),
--         ('anx_purge_debug_jwt',   '<<ANON>>',  'מפתח anon ציבורי — רק כדי לעבור את verify_jwt')
--       ) as t(nm, val, descr)
--     loop
--       if exists (select 1 from vault.secrets s where s.name = r.nm) then
--         perform vault.update_secret((select s.id from vault.secrets s where s.name = r.nm), r.val, r.nm, r.descr);
--       else
--         perform vault.create_secret(r.val, r.nm, r.descr);
--       end if;
--     end loop;
--   end $$;

-- ── 3 · הדופק ────────────────────────────────────────────────────────────
--
-- timeout_milliseconds גבוה בכוונה: לפונקציית הקצה יש תקציב של 45 שניות
-- והיא מוחקת עד 1000 קבצים בכל סבב פנימי. ברירת המחדל של pg_net היא שתי
-- שניות, שהיו חותכות כל ריצה שיש בה יותר מקומץ קבצים.
create or replace function public.anx_purge_debug_tick()
returns bigint
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_url text;
  v_tok text;
  v_jwt text;
  v_id  bigint;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'anx_purge_debug_url';
  select decrypted_secret into v_tok from vault.decrypted_secrets where name = 'anx_purge_debug_token';
  select decrypted_secret into v_jwt from vault.decrypted_secrets where name = 'anx_purge_debug_jwt';

  -- בלי אחד מהשלושה אין טעם לפנות לשרת, ושקט הוא לא תשובה.
  if v_url is null or v_tok is null or v_jwt is null then
    raise warning 'anx_purge_debug_tick: חסר סוד ב-Vault (url=% token=% jwt=%)',
      v_url is not null, v_tok is not null, v_jwt is not null;
    return null;
  end if;

  select net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || v_jwt,
      'apikey',        v_jwt,
      'x-anx-purge',   v_tok
    ),
    body := jsonb_build_object('source', 'pg_cron'),
    timeout_milliseconds := 60000
  ) into v_id;

  return v_id;
end $fn$;

revoke all on function public.anx_purge_debug_tick() from public, anon, authenticated;

-- ── 4 · העבודות ──────────────────────────────────────────────────────────
--
-- הפקודה עצמה היא קריאה לפונקציה אחת, בלי שום סוד בתוכה.
select cron.schedule(
  'anx-purge-debug-hourly',
  '17 * * * *',
  $$select public.anx_purge_debug_tick()$$
);

-- cron.job_run_details לא מתנקה לבד — אזהרה מפורשת בתיעוד של Supabase.
-- בלי העבודה הזאת, טבלת ההיסטוריה של המתזמן גדלה לנצח.
select cron.schedule(
  'anx-cron-history-trim',
  '41 4 * * 0',
  $$delete from cron.job_run_details where end_time < now() - interval '14 days'$$
);

-- ── 5 · בדיקה ────────────────────────────────────────────────────────────
--
--   select 'social-debug | files=' || count(*)
--          || ' | mb=' || round(coalesce(sum((metadata->>'size')::bigint),0)/1048576.0,1)
--          || ' | older48h=' || count(*) filter (where created_at < now() - interval '48 hours')
--     from storage.objects where bucket_id='social-debug';
--
--   select jobname || ' | ' || schedule || ' | active=' || active::text from cron.job;
--
--   select jobname || ' | ' || status || ' | ' || to_char(start_time,'DD.MM HH24:MI')
--     from cron.job_run_details d join cron.job j using (jobid)
--    order by start_time desc limit 10;
--
--   select 'id=' || id || ' | status=' || coalesce(status_code::text,'-')
--          || ' | ' || coalesce(left(content,120),'-')
--     from net._http_response order by created desc limit 5;
