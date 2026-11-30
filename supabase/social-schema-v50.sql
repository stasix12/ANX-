-- ─── v50 · ספירות הסינון מצטמצמות יחד עם החיפוש ──────────────────────────
--
--   "בקטגוריות זה לא משקף לי את המספר האמיתי של הערך חיפוש שאני מחפש
--    בקבוצות." — 30.11.2026
--
-- הוא צדק. social_catalog_facets() מ-v49 מקבלת אפס פרמטרים: ארבעה
-- GROUP BY על כל הטבלה, עם תנאי אחד שמשמיט שורות שהערך שלהן ריק. המסך
-- קורא לה פעם אחת בעלייה ולא קורא לה שוב, ולכן בזמן שרשימת התוצאות ירדה
-- ל-38 שורות הדרופדאון עדיין אמר "נדל״ן (2,324)". שני מספרים על מסך אחד
-- שנספרו על שתי קבוצות שורות שונות.
--
-- ─── הפונקציה הישנה נשארת בדיוק כפי שהיא ─────────────────────────────────
--
-- v49 לא נגעת. יש לה בדיקה שמצמידה את החתימה שלה עם סוגריים ריקים
-- (worker/test/catalog.test.ts), והלקוח עדיין נופל אליה כשהחדשה לא קיימת
-- — מסד שלא הריץ את v50 ממשיך לעבוד בדיוק כמו אתמול.
--
-- ─── כל סוג סופר בלי המסנן של עצמו ───────────────────────────────────────
--
-- זה לא קיצור דרך אלא ההתנהגות הנכונה: אילו ספירת הקטגוריות היתה מסוננת
-- גם לפי הקטגוריה שנבחרה, אז ברגע שבוחרים "נדל״ן" כל שאר האפשרויות היו
-- יורדות לאפס ואי אפשר היה להחליף קטגוריה בלי לאפס את הסינון. כך עובד
-- כל סינון מפואטי: כל רשימה מצטמצמת לפי האחרות ולא לפי עצמה.
--
-- ─── אפשר להריץ פעמיים ───────────────────────────────────────────────────

create or replace function public.social_catalog_facets_for(
  p_q text default '',
  p_city text default '',
  p_region text default '',
  p_language text default '',
  p_category text default ''
)
returns table (kind text, value text, groups bigint)
language sql
stable
security invoker
set search_path = public
as $$
  with filtered as (
    select city, region, language, category
    from public.social_group_catalog
    where (p_q = '' or name ilike '%' || p_q || '%')
  )
  select 'city'::text, city, count(*)
    from filtered
   where city <> ''
     and (p_region = '' or region = p_region)
     and (p_language = '' or language = p_language)
     and (p_category = '' or category = p_category)
   group by city
  union all
  select 'region'::text, region, count(*)
    from filtered
   where region <> ''
     and (p_city = '' or city = p_city)
     and (p_language = '' or language = p_language)
     and (p_category = '' or category = p_category)
   group by region
  union all
  select 'language'::text, language, count(*)
    from filtered
   where language <> ''
     and (p_city = '' or city = p_city)
     and (p_region = '' or region = p_region)
     and (p_category = '' or category = p_category)
   group by language
  union all
  select 'category'::text, category, count(*)
    from filtered
   where category <> ''
     and (p_city = '' or city = p_city)
     and (p_region = '' or region = p_region)
     and (p_language = '' or language = p_language)
   group by category
$$;

revoke all on function public.social_catalog_facets_for(text, text, text, text, text) from public;
grant execute on function public.social_catalog_facets_for(text, text, text, text, text) to authenticated;

do $$
begin
  raise notice 'v50 הותקן: ספירות הסינון מצטמצמות עכשיו יחד עם החיפוש.';
end $$;
