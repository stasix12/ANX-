'use client';

import { useRef } from 'react';
import { t } from '@/lib/social/i18n';
import { ActivityLogView } from '@/components/social/ActivityLogView';
import { SocialShell } from '@/components/social/SocialShell';

/**
 * /social/activity — the whole log, at its own address.
 *
 * ─── 13.12.2026 · THE BODY MOVED OUT, THE ROUTE DID NOT ───────────────────
 *
 *   "את ההיסטוריה של הפרסומים ואת הפעילות האחרונה אני רוצה להעביר לסרגל
 *    התחתון תחת השם ״היסטוריה״"
 *
 * The log now also renders inside /social/history, as its second view, and
 * that is the door on the tab bar. Everything that was in this file is in
 * ActivityLogView — same reader, same page size, same chips — so the two are
 * one screen rendered in two places rather than two screens that will drift.
 *
 * THE ROUTE STAYS, and deleting it would have been the module's oldest
 * mistake: the notification bell links here, by href, from a panel that is
 * open at the moment something has gone wrong. A 404 under that tap is
 * worse than a second address for the same list. It is also still in the
 * desktop toolbar, where there is room for both.
 *
 * Both "see everything" links in the module used to point at /social/history,
 * which lists social_queue: publications, not events. So a worker that
 * stopped, a round that was planned, a login Facebook challenged and every
 * invariant warning the system wrote about itself were visible for as long as
 * they fitted in a six-row card, and then gone. This is where they live.
 */
export default function ActivityPage() {
  /* The view fills this with its own reader; the gesture awaits it. See the
     note on ActivityLogView's `reloadRef`. */
  const reloadRef = useRef<(() => Promise<void>) | null>(null);
  return (
    <SocialShell
      title={t('מרכז פעילות')}
      lede="כל מה שהמערכת עשתה, מהחדש לישן"
      onRefresh={() => reloadRef.current?.() ?? Promise.resolve()}
    >
      <ActivityLogView reloadRef={reloadRef} />
    </SocialShell>
  );
}
