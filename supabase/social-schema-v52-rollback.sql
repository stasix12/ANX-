-- ─── ביטול v52 ───────────────────────────────────────────────────────────
--
-- מוריד את טבלת שיוכי הימים, את הטריגר שלה ואת הפונקציה שבודקת שהפוסט
-- שייך לקמפיין. שום פוסט, שום קמפיין ושום שורה בתור לא נוגעים.
--
-- ⚠ כל שיוכי הימים נמחקים ואי אפשר להחזיר אותם: הם קיימים רק כאן. קמפיין
--   שהיה מפרסם פוסט אחר בכל יום יחזור לפרסם את הפוסט הדלוק שלו בכל ימי
--   הפעילות — כלומר בדיוק ההתנהגות שהייתה לפני v52, וזו גם הסיבה שהביטול
--   בטוח: שום סבב לא נעצר בגללו.
--
-- כדי לשמור עותק לפני הביטול:
--
--   select campaign_id, weekday, post_id from public.social_campaign_post_days
--    order by campaign_id, weekday;

drop trigger if exists social_campaign_post_days_check on public.social_campaign_post_days;
drop trigger if exists social_campaign_post_days_stamp_tenant on public.social_campaign_post_days;
drop trigger if exists social_campaign_post_days_set_updated_at on public.social_campaign_post_days;
drop table if exists public.social_campaign_post_days;
drop function if exists public.social_campaign_post_days_check();

do $$
begin
  raise notice 'v52 בוטל: טבלת שיוכי הימים הוסרה. אף פוסט ואף קמפיין לא נמחקו.';
end $$;
