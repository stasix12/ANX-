-- ─── ביטול v53 ───────────────────────────────────────────────────────────
--
-- מוריד את טבלת המונה המצטבר, את הטריגר שמקפל אליה שורות שנמחקות, ואת
-- פונקציית השחזור. שום שורה ב-social_queue, שום פוסט, שום קבוצה ושום
-- קמפיין לא נוגעים — הכיוון כאן הוא רק פנימה, אף פעם לא החוצה.
--
-- ⚠ מה שנמחק ואי אפשר להחזיר: כל פרסום שכבר אינו ב-social_queue. אלה שתי
--   קבוצות —
--     • source='activity_log' — ניתן לשחזר שוב, כל עוד יומן הפעילות קיים:
--       מריצים מחדש את social_backfill_publication_archive() אחרי התקנה
--       מחדש של v53, והוא יחזיר בדיוק את אותן שורות.
--     • source='deleted_row' — אלה שורות שהטריגר תפס ברגע שנמחקו, ושאין
--       להן זכר בשום מקום אחר. הן אובדות לתמיד.
--
-- כדי לשמור עותק לפני הביטול:
--
--   select queue_id, tenant_id, outcome, at, source
--     from public.social_publication_archive
--    order by at;
--
-- ואחרי הביטול המונה חוזר לספור רק את מה שעדיין בתור — כלומר שוב יורד
-- בכל מחיקת פוסט או קבוצה, שזו ההתנהגות שהייתה לפני v53.

drop trigger if exists social_queue_archive_before_delete on public.social_queue;
drop function if exists public.social_queue_archive_terminal();
drop function if exists public.social_backfill_publication_archive();
drop table if exists public.social_publication_archive;
