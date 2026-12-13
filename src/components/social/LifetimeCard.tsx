'use client';

import Link from 'next/link';
import { t } from '@/lib/social/i18n';
import { formatDateHe } from '@/lib/social/time';
import { Card, Skeleton, TONE_TEXT, type Tone } from '@/components/social/ui';
import type { LifetimeStats } from '@/lib/social/client';

/**
 * ─── 13.12.2026 · כמה פוסטים יצאו מתחילת השימוש ───────────────────────────
 *
 *   "שיראה את המספר פוסטים שיצאו מתחילת השימוש בתוכנה אצל כל משתמש
 *    ויספור מרגע ההפעלה."
 *
 * THE NUMBER ON THIS CARD IS NOT A COUNT OF social_queue, and that is the
 * entire reason the card needed a mechanism before it could have a face.
 * social_queue.post_id and .target_id are both ON DELETE CASCADE: deleting one
 * post erases every publication it ever produced, and deleting a group erases
 * every publication ever made to it. On 13.12.2026 a straight count of that
 * table was 992 publications short of what had really happened.
 *
 * So lifetimeStats() adds the rows that still exist to the rows that do not
 * (social_publication_archive, v53), and the archive's primary key is the
 * publication's own id — so the database itself refuses to hold one
 * publication twice. See the long note above lifetimeStats() in client.ts.
 *
 * "אצל כל משתמש" IS NOT DONE BY THIS FILE AND MUST NOT BE. Both reads are
 * RLS-scoped — `tenant_id in (select unnest(social_tenant_ids()))`, the same
 * predicate on social_queue and on the archive — so the number a person sees
 * is their own account's, decided by Postgres and never by a filter a
 * component could get wrong. This file is handed a total; it draws it.
 *
 * ─── WHAT IS DELIBERATELY NOT HERE ───────────────────────────────────────
 *
 * NO NEW DESIGN LANGUAGE. The product already has `Card`, and the figure
 * treatment is the one the stat strip uses on the same screen: the figure
 * leads, its name is read second, and a value of 0 goes neutral because a red
 * zero is noise rather than a warning. The performance screen's anxp-* classes
 * are namespaced to that screen on purpose and are not borrowed here.
 *
 * NO ESTIMATES AND NO PLACEHOLDERS. `null` is not 0 anywhere on this card: an
 * account that has never finished a publication has NO success rate, and "0%"
 * over it reads as a catastrophe rather than as a blank page. The same for a
 * first publication that does not exist yet — there is a sentence for that
 * case, not a fabricated date.
 */

/** The small outline marks. 14px glyphs, drawn inline like the strip's own. */
function SentMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 3 10.5 13.5" />
      <path d="M21 3l-6.8 18-3.7-7.5L3 9.8 21 3Z" />
    </svg>
  );
}

function FailMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="m9 9 6 6M15 9l-6 6" />
    </svg>
  );
}

function RateMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="8.4" />
      <circle cx="12" cy="12" r="3.4" />
      <path d="M12 3.6v2.4M12 18v2.4M3.6 12H6M18 12h2.4" />
    </svg>
  );
}

function StartMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3.4" y="5" width="17.2" height="15.6" rx="2.6" />
      <path d="M3.4 10h17.2M8 3.4v3.2M16 3.4v3.2" />
    </svg>
  );
}

/** One supporting figure under the headline. */
function Small({
  icon,
  value,
  label,
  tone,
}: {
  icon: React.ReactNode;
  value: string;
  label: string;
  tone: Tone;
}) {
  return (
    <div className="flex min-w-0 flex-col items-center px-1 text-center">
      <span className={`inline-flex ${TONE_TEXT[tone]}`} aria-hidden>
        {icon}
      </span>
      <b dir="ltr" className={`mt-0.5 text-[clamp(14px,4.2vw,18px)] font-extrabold leading-[1.1] tabular-nums ${TONE_TEXT[tone]}`}>
        {value}
      </b>
      <span dir="auto" className="text-[clamp(9.5px,2.7vw,11px)] font-bold leading-[1.15] text-mist-100">
        {label}
      </span>
    </div>
  );
}

export function LifetimeCard({ stats, error = false }: { stats: LifetimeStats | null; error?: boolean }) {
  /*
   * A FAILED READ SAYS SO. It used to be tempting to leave the skeleton up —
   * it looks calmer — but a skeleton that will never resolve is the screen
   * claiming to be loading something it has already given up on, which is the
   * decorative state this product is not allowed to have. One sentence, and
   * the card keeps its place in the scroll.
   */
  if (error && !stats) {
    return (
      <Card title={t('מתחילת השימוש')}>
        <p dir="auto" className="text-center text-xs font-semibold text-mist-500">
          {t('לא הצלחנו לקרוא את המונה.')}
        </p>
      </Card>
    );
  }

  /*
   * THE SKELETON IS THE CARD'S OWN, not the screen's. This read is not in the
   * dashboard's wave — see the dashboard's note — so the card arrives a moment
   * after everything around it, and a card that pops into existence moves the
   * whole scroll under a thumb that is already travelling.
   */
  if (!stats) {
    return (
      <Card title={t('מתחילת השימוש')} subtitle={t('כל מה שיצא מהחשבון הזה, מהפרסום הראשון ועד עכשיו')}>
        <div className="space-y-3">
          <Skeleton className="mx-auto h-12 w-32" />
          <Skeleton className="h-10 w-full" />
        </div>
      </Card>
    );
  }

  const { published, failed, successRate, firstAt, recovered } = stats;

  return (
    <Card
      title={t('מתחילת השימוש')}
      subtitle={t('כל מה שיצא מהחשבון הזה, מהפרסום הראשון ועד עכשיו')}
      action={
        <Link
          href="/social/history?status=published"
          className="inline-flex min-h-11 min-w-11 items-center justify-center px-3 text-sm font-bold text-brand-400"
        >
          {t('הצג הכול')} ←
        </Link>
      }
    >
      {/*
        THE HEADLINE IS THE WHOLE REQUEST. One figure, the largest on the card,
        with the word "פרסומים" under it — everything else on this card is
        context for it rather than a peer of it.
      */}
      <div className="text-center">
        <b dir="ltr" className="block text-[clamp(34px,11vw,46px)] font-extrabold leading-[1.02] tabular-nums text-mist-100">
          {published.toLocaleString('he-IL')}
        </b>
        <span dir="auto" className="mt-0.5 block text-[13px] font-bold leading-tight text-mist-100">
          {t('פרסומים לקבוצות')}
        </span>
      </div>

      {/*
        THE THREE THAT GIVE IT MEANING. A hairline rather than three more
        cards: the panel they sit in is one panel, which is the rule the stat
        strip above already carries.
      */}
      <div className="mt-3.5 grid grid-cols-3 border-t border-ink-700 pt-3 [&>*]:min-w-0">
        <Small
          icon={<FailMark />}
          /* 0 goes neutral whatever the metric — a red zero is noise. */
          tone={failed ? 'bad' : 'neutral'}
          value={failed.toLocaleString('he-IL')}
          label={t('נכשלו')}
        />
        <Small
          icon={<RateMark />}
          tone={successRate === null ? 'neutral' : 'brand'}
          /* NULL IS NOT ZERO: before anything has reached a final status there
             is no rate at all, and 0% over it is a lie about the account. */
          value={successRate === null ? '—' : `${successRate.toFixed(1)}%`}
          label={t('אחוז הצלחה')}
        />
        <Small
          icon={<StartMark />}
          tone="neutral"
          value={firstAt ? formatDateHe(firstAt) : '—'}
          label={t('הפרסום הראשון')}
        />
      </div>

      {/*
        ─── WHERE PART OF THE TOTAL CAME FROM, SAID OUT LOUD ─────────────────
        *
        * "יש לפרט את מקורות הנתונים ששימשו לשחזור" — and this is the honest
        * place for it: the figure above is bigger than the queue, and a person
        * who counts the history screen's rows will find fewer. The line only
        * exists when there is something to disclose.
      */}
      {recovered > 0 && (
        <p dir="auto" className="mt-2.5 text-center text-[11px] font-semibold leading-snug text-mist-500">
          {/* ONE SENTENCE, NOT THREE FRAGMENTS: a line assembled from pieces
              translates into word order that belongs to Hebrew and to no
              other language. See RU_PAT for the Russian. */}
          {t(`מתוכם ${recovered.toLocaleString('he-IL')} שוחזרו מיומן הפעילות אחרי שהשורות המקוריות נמחקו`)}
        </p>
      )}

      {/* NO FIRST PUBLICATION YET — a sentence, never a fabricated date. */}
      {published === 0 && failed === 0 && (
        <p dir="auto" className="mt-2.5 text-center text-[11px] font-semibold leading-snug text-mist-500">
          {t('עוד לא יצא פרסום מהחשבון הזה. המונה יתחיל לספור מהפרסום הראשון.')}
        </p>
      )}
    </Card>
  );
}
