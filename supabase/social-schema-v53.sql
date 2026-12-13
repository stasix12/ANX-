-- ─── v53 · מונה פרסומים מצטבר, שאינו תלוי בתור הפעיל ─────────────────────
--
--   "יש לוודא שמונה סה״כ הפרסומים מציג את כלל הפרסומים שבוצעו מאז היום
--    הראשון שבו המשתמש התחיל להשתמש במערכת... המונה המצטבר לא יתאפס בעקבות
--    מחיקת קמפיין, מחיקת פוסט, ניקוי תור הפרסומים..." — 13.12.2026
--
-- ─── למה זה בכלל צריך להתקיים ─────────────────────────────────────────────
--
-- כי social_queue איננה היסטוריה. שניים מהמפתחות הזרים שלה הם CASCADE:
--
--     social_queue.post_id   -> social_posts    on delete cascade
--     social_queue.target_id -> social_targets  on delete cascade
--
-- כלומר מחיקת פוסט אחד מוחקת כל פרסום שהוא אי פעם ייצר, ומחיקת קבוצה
-- מוחקת כל פרסום שנעשה אליה. ספירה ישירה מ-social_queue סופרת את מה שעדיין
-- לא נמחק — וזה בדיוק מה שהדרישה אוסרת.
--
-- נמדד על המסד החי ב-13.12.2026: יומן הפעילות החזיק 19,426 אירועי published
-- מול 19,157 שורות published בתור. ההפרש אינו תיאורטי.
--
-- ─── מה הטבלה הזאת מחזיקה ─────────────────────────────────────────────────
--
-- את השורות שכבר אינן. הסכום הוא "מה שחי בתור" ועוד "מה שכאן", והוא יכול
-- רק לעלות.
--
-- המפתח הראשי הוא queue_id — מזהה הפרסום עצמו. כלומר חוק "אין ספירה כפולה"
-- נאכף על ידי המסד ולא על ידי קוד: אותו פרסום לא יכול להיכנס פעמיים, לא
-- מהטריגר, לא מהשחזור, ולא משחזור שרץ עשר פעמים.
--
-- ─── ומה היא לא עושה ──────────────────────────────────────────────────────
--
-- היא לא נוגעת במסלול הפרסום. הטריגר הוא BEFORE DELETE בלבד: הוא אינו נדלק
-- על ה-INSERT ואף לא על ה-UPDATE שהעובד כותב כשהוא מפרסם. "אין לבצע...
-- שינויים במנגנון הפרסום הקיים" — ומחיקה אינה חלק ממנו.
--
-- והוא עטוף ב-EXCEPTION WHEN OTHERS THEN NULL בכוונה: מונה לעולם לא יפיל
-- מחיקה. אם משהו כאן נשבר, הפוסט עדיין נמחק והמשתמש לא נתקע.
--
-- ─── נמדד לפני הכתיבה ─────────────────────────────────────────────────────
--
-- ש-CASCADE מההורה אכן מדליק טריגר שורה על הבת — זה אינו מובן מאליו, ולולא
-- זה כל המנגנון היה חסר תועלת. נבדק על Postgres אמיתי: מחיקת ההורה העבירה
-- את שתי השורות הסופיות לארכיון והשאירה את הלא-סופית בחוץ.

create table if not exists public.social_publication_archive (
  queue_id    uuid primary key,
  tenant_id   uuid not null,
  outcome     text not null check (outcome in ('published','failed')),
  at          timestamptz,
  source      text not null,            -- 'deleted_row' | 'activity_log'
  recorded_at timestamptz not null default now()
);

create index if not exists social_publication_archive_tenant_outcome
  on public.social_publication_archive (tenant_id, outcome);
create index if not exists social_publication_archive_tenant_at
  on public.social_publication_archive (tenant_id, at);

alter table public.social_publication_archive enable row level security;

-- אותה הפרדה בדיוק שיש על social_queue ועל יומן הפעילות. בלי זה, "לשמור על
-- הפרדת נתונים מלאה בין חשבונות משתמשים" היה נשבר דווקא בטבלה שאוספת הכל.
-- מוגן ב-DO כי סכימת הבדיקות מורצת לפי הסדר, ו-social_tenant_ids() נוצרת
-- בקובץ קודם: אם היא עדיין איננה, הטבלה נשארת סגורה לגמרי ולא נפתחת בטעות.
do $$
begin
  if to_regprocedure('public.social_tenant_ids()') is not null then
    drop policy if exists "admin select" on public.social_publication_archive;
    create policy "admin select" on public.social_publication_archive
      for select using (tenant_id in (select unnest(social_tenant_ids())));
  end if;
end $$;

-- אין מדיניות insert/update/delete, וזה מכוון: לטבלה הזאת כותבים רק הטריגר
-- והשחזור, שניהם SECURITY DEFINER. משתמש אינו יכול להזיז את המונה שלו.

-- ─── הקיפול, ברגע האחרון שבו עוד אפשר לקרוא שורה שנמחקת ──────────────────
create or replace function public.social_queue_archive_terminal()
returns trigger language plpgsql security definer set search_path = public as $fn$
begin
  begin
    if old.status in ('published','failed') then
      insert into public.social_publication_archive (queue_id, tenant_id, outcome, at, source)
      values (old.id, old.tenant_id, old.status,
              coalesce(old.published_at, old.updated_at, old.scheduled_at), 'deleted_row')
      on conflict (queue_id) do nothing;
    end if;
  exception when others then null;   -- מונה לעולם לא יחסום מחיקה
  end;
  return old;
end $fn$;

drop trigger if exists social_queue_archive_before_delete on public.social_queue;
create trigger social_queue_archive_before_delete
  before delete on public.social_queue
  for each row execute function public.social_queue_archive_terminal();

-- ─── שחזור מה שכבר אבד, וניתן להרצה חוזרת ────────────────────────────────
--
-- רק מזהים שיומן הפעילות זוכר ו-social_queue כבר אינה מחזיקה. היומן מחזיק
-- אירוע published אחד לכל פרסום (נמדד: 19,426 אירועים, 19,426 מזהים שונים),
-- אבל publish_failed נכתב שוב בכל ניסיון — ולכן distinct on, ש"ניסיונות
-- חוזרים לא ייספרו כפרסומים נוספים".
--
-- ו-published מסודר ראשון: שורה שנכשלה פעמיים ואז פורסמה נספרת כפרסום אחד,
-- לא ככישלון.
create or replace function public.social_backfill_publication_archive()
returns bigint language plpgsql security definer set search_path = public as $fn$
declare n bigint;
begin
  with src as (
    select distinct on (l.meta->>'queueId')
      (l.meta->>'queueId')::uuid as queue_id, l.tenant_id,
      case when l.event = 'published' then 'published' else 'failed' end as outcome, l.at
    from public.social_activity_log l
    where l.event in ('published','publish_failed')
      and l.meta->>'queueId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      and not exists (select 1 from public.social_queue q where q.id = (l.meta->>'queueId')::uuid)
    order by l.meta->>'queueId', (l.event = 'published') desc, l.at asc
  ), ins as (
    insert into public.social_publication_archive (queue_id, tenant_id, outcome, at, source)
    select queue_id, tenant_id, outcome, at, 'activity_log' from src
    on conflict (queue_id) do nothing
    returning 1
  )
  select count(*) into n from ins;
  return n;
end $fn$;

revoke all on function public.social_backfill_publication_archive() from public, anon, authenticated;
