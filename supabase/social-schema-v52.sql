-- ─── v52 · פוסט אחד ליום בקמפיין: שיוך ימי פרסום לכל פוסט ────────────────
--
--   "לאפשר למשתמש להגדיר לכל פוסט בנפרד את ימי הפרסום שלו מתוך ימי הפעילות
--    שנבחרו לסבב. חוק מערכת מחייב: לא ניתן לשייך יותר מפוסט אחד לאותו יום
--    באותו קמפיין." — 11.12.2026
--
-- ─── למה טבלה, ולא עמודה ──────────────────────────────────────────────────
--
-- אפשר היה לשמור מערך ימים על כל פוסט. אסור, כי את החוק הזה אי אפשר לאכוף
-- על מערך: אין ב-Postgres אילוץ ייחודיות על איבר בתוך מערך. "לבצע אכיפת
-- ייחודיות ברמת מסד הנתונים עבור מזהה קמפיין ויום בשבוע" היא דרישה שרק
-- מפתח ראשי על (campaign_id, weekday) עונה עליה.
--
-- וזה גם מה שעונה על "לבצע ולידציה גם בצד השרת ולא רק בממשק המשתמש" ועל
-- "למנוע התנגשויות גם כאשר המשתמש מבצע שינויים במקביל ממספר מכשירים":
-- אין במוצר הזה שכבת שרת לכתיבות האלה — הדפדפן כותב ישירות ל-Supabase —
-- ולכן האכיפה היחידה שאי אפשר לעקוף היא במסד עצמו. שני טלפונים שמנסים
-- לשייך את יום ראשון לשני פוסטים שונים באותו רגע: הראשון נכנס, השני מקבל
-- שגיאת ייחודיות, והמסך אומר למי היום שייך.
--
-- ─── מה קורה כשמוחקים ─────────────────────────────────────────────────────
--
-- on delete cascade על שני המפתחות, וזו התשובה לשני תרחישי ה-QA:
--   • "מחיקת פוסט ושחרור הימים שלו" — הפוסט נמחק, השורות שלו כאן נעלמות,
--     והימים משתחררים מיד לפוסט אחר. בלי זה היה נשאר יום תפוס לנצח על ידי
--     פוסט שאיננו.
--   • קמפיין שנמחק לוקח איתו את השיוכים שלו, שממילא אין להם משמעות בלעדיו.
-- שום פוסט ושום קמפיין לא נמחקים בגלל הטבלה הזאת — הכיוון הוא רק הפוך.
--
-- ─── מה זה לא עושה ────────────────────────────────────────────────────────
--
-- לא כותב שום שיוך בעצמו. טבלה ריקה פירושה "אף פוסט לא שויך לאף יום",
-- והמוצר מתנהג בדיוק כמו היום: הסבב מפרסם את הפוסט הדלוק שלו בכל ימי
-- הפעילות. רק אחרי שהבעלים משייך יום אחד לפחות, הבחירה עוברת להיות לפי יום.
-- "אין לפגוע בפונקציונליות הקיימת" — וקמפיין חי לא משנה את התנהגותו
-- ברגע שהקובץ הזה רץ.
--
-- לא נוגע ב-social_schedules.weekly, לא בתור, לא בתקרות ולא בהשהיות.
--
-- ─── אפשר להריץ פעמיים ─────────────────────────────────────────────────────
--
-- וגם אפשר להריץ אותו בלי ש-v51 רץ: אין בין השניים שום תלות.
--
-- כמה שורות זה אצלך — אחרי הריצה, כדי לראות שהטבלה קיימת וריקה:
--
--   select count(*) as "שיוכי ימים" from public.social_campaign_post_days;

create table if not exists public.social_campaign_post_days (
  campaign_id uuid not null references public.social_campaigns (id) on delete cascade,
  -- 0 = ראשון … 6 = שבת, אותה ספירה בדיוק ש-zonedWeekday מחזירה בקוד
  -- (src/lib/social/time.ts) ושבה נשמרים ימי הפעילות של הסבב.
  weekday smallint not null check (weekday between 0 and 6),
  post_id uuid not null references public.social_posts (id) on delete cascade,
  tenant_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- ─── החוק עצמו ──────────────────────────────────────────────────────────
  -- מפתח ראשי ולא אינדקס ייחודי: זהו הדבר שהשורה היא, ולא תכונה שלה.
  -- קמפיין ויום — תשובה אחת, תמיד.
  primary key (campaign_id, weekday)
);

-- "אילו ימים יש לפוסט הזה" היא השאלה שהמסך שואל על כל פוסט ברשימה, ובלי
-- אינדקס היא סריקה של כל השיוכים בחשבון.
create index if not exists social_campaign_post_days_post_idx
  on public.social_campaign_post_days (post_id);

drop trigger if exists social_campaign_post_days_set_updated_at on public.social_campaign_post_days;
create trigger social_campaign_post_days_set_updated_at
  before update on public.social_campaign_post_days
  for each row execute function public.set_updated_at();

-- ─── הפוסט חייב להיות של הקמפיין ──────────────────────────────────────────
--
-- אילוץ CHECK לא יכול להסתכל על טבלה אחרת, ומפתח זר מורכב היה דורש אינדקס
-- ייחודי על (id, campaign_id) ב-social_posts ועמודה שלא יכולה להיות NULL —
-- שינוי בטבלה קיימת, בשביל חוק ששייך לכאן. טריגר אומר את זה במקום אחד:
-- שיוך של פוסט לקמפיין שהוא לא שייך אליו נדחה, ולא משנה מי שלח אותו.
-- "אין לסמוך על מזהה שנשלח מה-Frontend בלבד."
create or replace function public.social_campaign_post_days_check()
  returns trigger
  language plpgsql
  security definer
  set search_path = public
as $$
declare owner uuid;
begin
  select campaign_id into owner from public.social_posts where id = new.post_id;
  if owner is null or owner <> new.campaign_id then
    raise exception 'הפוסט הזה לא שייך לקמפיין שביקשתם לשייך אותו בו.'
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

drop trigger if exists social_campaign_post_days_check on public.social_campaign_post_days;
create trigger social_campaign_post_days_check
  before insert or update on public.social_campaign_post_days
  for each row execute function public.social_campaign_post_days_check();

comment on table public.social_campaign_post_days is
  'Which post of a campaign publishes on which weekday. The primary key (campaign_id, weekday) IS the rule "one post per day per campaign" — it cannot be enforced anywhere else, because the browser writes straight to Supabase. An empty table means no assignments at all, and the campaign then behaves exactly as it did before v52.';

-- ─── הרשאות, בדיוק כמו בכל טבלה אחרת ──────────────────────────────────────
--
-- אותם ארבעה שמות של כללים, מאותה סיבה ש-v16 כותב: Postgres מאחד כללים
-- מתירניים ב-OR, ולכן שם אחד לכל פועל הוא הצורה היחידה שבה הקובץ שרץ
-- אחרון באמת מחליט. ועל מסד שבו הדיירות עוד לא הוקמה — בדיוק כמו טבלאות
-- הגילוי ב-v39 — הטבלה נפתחת לכל משתמש מחובר, כי לנעול עכשיו זה להסתיר
-- מהבעלים את השורות שלו עצמו.
do $$
declare ready boolean;
begin
  ready := exists (select 1 from public.social_tenants)
       and exists (select 1 from public.social_tenant_members);

  alter table public.social_campaign_post_days enable row level security;

  if ready then
    drop trigger if exists social_campaign_post_days_stamp_tenant on public.social_campaign_post_days;
    create trigger social_campaign_post_days_stamp_tenant
      before insert on public.social_campaign_post_days
      for each row execute function public.social_stamp_tenant();
    update public.social_campaign_post_days set tenant_id = public.social_default_tenant() where tenant_id is null;
    alter table public.social_campaign_post_days alter column tenant_id set not null;
    create index if not exists social_campaign_post_days_tenant_idx
      on public.social_campaign_post_days (tenant_id);

    drop policy if exists "admin select" on public.social_campaign_post_days;
    create policy "admin select" on public.social_campaign_post_days for select to authenticated
      using (tenant_id in (select unnest(public.social_tenant_ids())));
    drop policy if exists "admin insert" on public.social_campaign_post_days;
    create policy "admin insert" on public.social_campaign_post_days for insert to authenticated
      with check (tenant_id in (select unnest(public.social_tenant_ids())));
    drop policy if exists "admin update" on public.social_campaign_post_days;
    create policy "admin update" on public.social_campaign_post_days for update to authenticated
      using (tenant_id in (select unnest(public.social_tenant_ids())))
      with check (tenant_id in (select unnest(public.social_tenant_ids())));
    drop policy if exists "admin delete" on public.social_campaign_post_days;
    create policy "admin delete" on public.social_campaign_post_days for delete to authenticated
      using (tenant_id in (select unnest(public.social_tenant_ids())));
  else
    raise notice 'אין עדיין עסק במערכת — שיוכי הימים נפתחו לכל משתמש מחובר, כמו שאר הטבלאות לפני v16.';
    drop policy if exists "admin select" on public.social_campaign_post_days;
    create policy "admin select" on public.social_campaign_post_days for select to authenticated using (true);
    drop policy if exists "admin insert" on public.social_campaign_post_days;
    create policy "admin insert" on public.social_campaign_post_days for insert to authenticated with check (true);
    drop policy if exists "admin update" on public.social_campaign_post_days;
    create policy "admin update" on public.social_campaign_post_days for update to authenticated using (true) with check (true);
    drop policy if exists "admin delete" on public.social_campaign_post_days;
    create policy "admin delete" on public.social_campaign_post_days for delete to authenticated using (true);
  end if;
end $$;

do $$
begin
  raise notice 'v52 הותקן: שיוך ימי פרסום לפוסטים. הטבלה ריקה, ולכן שום קמפיין לא שינה התנהגות.';
end $$;
