'use client';

import Link from 'next/link';
import { keep } from '@/lib/social/i18n';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { SocialShell } from '@/components/social/SocialShell';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  MethodBadge,
  Notice,
  Skeleton,
  SkeletonList,
  Toggle,
  useConfirm,
  useToast,
} from '@/components/social/ui';
import { callSocialApi, listTargets, updateTarget } from '@/lib/social/client';
import { Stamp } from '@/components/social/DateTime';
import { counted, loadOrStall } from '@/lib/social/time';
import { PERMISSION_LABEL, REQUIRED_SCOPES, type SocialAccount, type SocialTarget } from '@/lib/social/types';
import { friendlyMessage } from '@/lib/social/errors';
import { TagIcon } from '@/components/icons';

interface Status {
  configured: { facebookApp: boolean; serviceRole: boolean; encryptionKey: boolean; cronSecret: boolean };
  account: SocialAccount | null;
}

/**
 * Every field below is read defensively, and that is not paranoia.
 *
 * `callSocialApi` treats any 200 as a success and falls back to `{}` when the
 * body will not parse — a captive-portal page, a CDN interstitial or an SSO
 * page on hotel wifi all arrive that way. `status.configured.facebookApp` then
 * threw, and the whole screen was replaced by Next's English error frame
 * inside an RTL Hebrew product, with reloading re-fetching the same response.
 * `granted_scopes` has the same shape of problem from the other end: an
 * account row written before the column existed comes back without it.
 *
 * A missing field now reads as "not configured" / "not granted", which is the
 * truthful reading of "the server did not tell us it was", and the screen
 * stays usable.
 */
const CONFIGURED_FALLBACK: Status['configured'] = {
  facebookApp: false,
  serviceRole: false,
  encryptionKey: false,
  cronSecret: false,
};

export default function TargetsPage() {
  return (
    <Suspense fallback={<SocialShell title="דפי פייסבוק" lede="דפים שמפרסמים דרך ה-API הרשמי"><Loading /></SocialShell>}>
      <TargetsScreen />
    </Suspense>
  );
}

function TargetsScreen() {
  const params = useSearchParams();
  const [targets, setTargets] = useState<SocialTarget[] | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const toast = useToast();
  const confirm = useConfirm();

  const load = useCallback(async () => {
    const [t, s] = await loadOrStall(() => Promise.all([listTargets(), callSocialApi<Status>('/api/social/status', { method: 'GET' })]));
    setTargets(t);
    setStatus(s);
  }, []);

  /**
   * A failed first read left a red banner over skeletons that shimmered for
   * ever, and the only way forward on a phone was a browser reload. Retry
   * drops back to "not known yet" — so the counts below go back to skeletons
   * rather than showing the previous attempt's numbers as if they were fresh.
   */
  const retry = useCallback(() => {
    setError(null);
    setTargets(null);
    setStatus(null);
    load().catch((err) => setError(friendlyMessage(err, 'טעינה נכשלה.')));
  }, [load]);

  useEffect(() => {
    load().catch((err) => setError(friendlyMessage(err, 'טעינה נכשלה.')));
    const connect = params.get('connect');
    if (connect === 'ok') setFlash(`פייסבוק חובר בהצלחה. סונכרנו ${counted(Number(params.get('pages') ?? 0), 'דף אחד', 'דפים', 'שני דפים')}.`);
    if (connect === 'declined') setFlash('ההתחברות בוטלה בפייסבוק — לא ניתנו הרשאות.');
    if (connect === 'state') setFlash('בדיקת האבטחה (state) נכשלה. נסו להתחבר שוב מהדפדפן הזה.');
    if (connect === 'error') setFlash(`ההתחברות נכשלה: ${params.get('message') ?? ''}`);
  }, [load, params]);

  async function connect() {
    setBusy('connect');
    try {
      const { url } = await callSocialApi<{ url: string }>('/api/social/facebook/connect');
      window.location.href = url;
    } catch (err) {
      setError(friendlyMessage(err, 'ההתחברות נכשלה.'));
      setBusy(null);
    }
  }

  async function act(key: string, fn: () => Promise<unknown>, done?: string) {
    setBusy(key);
    setError(null);
    try {
      await fn();
      if (done) toast(done);
      await load();
    } catch (err) {
      toast(friendlyMessage(err, 'הפעולה נכשלה.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  const account = status?.account ?? null;
  const configured = status?.configured ?? CONFIGURED_FALLBACK;
  const grantedScopes: string[] = Array.isArray(account?.granted_scopes) ? account.granted_scopes : [];
  const missing = account ? REQUIRED_SCOPES.filter((s) => !grantedScopes.includes(s)) : [];
  const envMissing = status
    ? [
        !configured.facebookApp && 'FACEBOOK_APP_ID / FACEBOOK_APP_SECRET',
        !configured.serviceRole && 'SUPABASE_SERVICE_ROLE_KEY',
        !configured.encryptionKey && 'SOCIAL_ENCRYPTION_KEY',
        !configured.cronSecret && 'SOCIAL_CRON_SECRET',
      ].filter(Boolean)
    : [];

  const pages = (targets ?? []).filter((t) => t.channel === 'facebook_page');
  const groups = (targets ?? []).filter((t) => t.channel === 'facebook_group' || t.channel === 'facebook_group_manual');

  return (
    <SocialShell title="דפי פייסבוק" lede="דפים שמפרסמים דרך ה-API הרשמי">
      <div className="space-y-5">
        {flash && <Notice tone="info">{flash}</Notice>}
        {error && <ErrorState message={error} onRetry={retry} />}
        {envMissing.length > 0 && (
          <Notice tone="warn">
            חסרים משתני סביבה בשרת: <code dir="ltr">{envMissing.join(', ')}</code>. ראו docs/SOCIAL.md.
          </Notice>
        )}

        <Card title="חשבון פייסבוק">
          {!status && !error && <Loading />}
          {status && !account && (
            <div className="space-y-3">
              <p className="text-sm text-mist-300">
                ההתחברות היא דרך Facebook Login הרשמי של Meta. המערכת לא רואה ולא שומרת סיסמה — רק טוקן גישה מוצפן, בצד השרת, עם ההרשאות המינימליות:{' '}
                <code dir="ltr">{REQUIRED_SCOPES.join(', ')}</code>.
              </p>
              <Button busy={busy === 'connect'} onClick={connect} disabled={!configured.facebookApp}>
                התחבר עם פייסבוק
              </Button>
            </div>
          )}
          {account && (
            <div className="space-y-3">
              <div className="grid gap-2 text-sm sm:grid-cols-2 [&>*]:min-w-0">
                <p>
                  <span className="text-mist-500">מחובר בתור:</span> <strong className="text-mist-100" data-no-translate>{account.name}</strong>
                </p>
                <p>
                  <span className="text-mist-500">תוקף הטוקן:</span> <strong className="text-mist-100">{account.token_expires_at ? <Stamp iso={account.token_expires_at} /> : 'ללא תפוגה'}</strong>
                </p>
                <p>
                  <span className="text-mist-500">סנכרון אחרון:</span> <strong className="text-mist-100"><Stamp iso={account.last_synced_at} /></strong>
                </p>
                <p>
                  <span className="text-mist-500">הרשאות:</span>{' '}
                  {REQUIRED_SCOPES.map((s) => (
                    <span key={s} dir="ltr" className={`me-1 inline-block rounded px-1.5 text-xs font-bold ${grantedScopes.includes(s) ? 'bg-success-400/12 text-success-400' : 'bg-error-300/12 text-error-400'}`}>
                      {s}
                    </span>
                  ))}
                </p>
              </div>
              {missing.length > 0 && (
                <Notice tone="warn">
                  Meta לא אישרה: <code dir="ltr">{missing.join(', ')}</code>. בלי pages_manage_posts אי אפשר לפרסם לדפים דרך API — התחברו מחדש ואשרו את כל ההרשאות.
                </Notice>
              )}
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" busy={busy === 'sync'} onClick={() => act('sync', () => callSocialApi('/api/social/targets/sync'), 'היעדים סונכרנו.')}>
                  סנכרן דפים והרשאות
                </Button>
                <Button variant="secondary" busy={busy === 'connect'} onClick={connect}>
                  התחבר מחדש
                </Button>
                <Button
                  variant="danger"
                  busy={busy === 'revoke'}
                  onClick={async () => {
                    const ok = await confirm.ask({
                      title: 'לנתק את פייסבוק?',
                      body: 'ההרשאה תבוטל אצל Meta וכל הטוקנים יימחקו מהשרת. פרסום לדפים ייפסק עד שתתחברו שוב. פרסום בקבוצות לא מושפע.',
                      confirmLabel: 'נתק ומחק טוקנים',
                      danger: true,
                    });
                    if (ok) act('revoke', () => callSocialApi('/api/social/facebook/revoke'), 'החיבור נותק והטוקנים נמחקו.');
                  }}
                >
                  נתק ומחק טוקנים
                </Button>
              </div>
            </div>
          )}
        </Card>

        {/* The count is in the title, so the title cannot carry one until the
            read has landed: "דפים שאתם מנהלים (0)" over a skeleton told the
            owner they have no pages at the exact moment we did not know. */}
        <Card title={targets === null ? 'דפים שאתם מנהלים' : `דפים שאתם מנהלים (${pages.length})`} subtitle="מתפרסמים דרך Graph API הרשמי של Meta">
          {targets === null && !error && <SkeletonList rows={2} />}
          {targets && pages.length === 0 && (
            <EmptyState
              icon={<TagIcon className="h-5 w-5" />}
              title="אין דפים מחוברים"
              description='התחברו לפייסבוק ולחצו "סנכרן". מוצגים רק דפים שאתם מנהלים ושנתתם להם הרשאת פרסום.'
            />
          )}
          {pages.length > 0 && (
            <ul className="divide-y divide-ink-700">
              {pages.map((t) => (
                <li key={t.id} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 grow">
                    {/* min-h-11: the row's Toggle is 44px and this was a 24px
                        line of text beside it — the one sub-44px target here.
                        The name keeps its own box so `truncate` still has a
                        block container to ellipsise inside. */}
                    <a href={t.url || undefined} target="_blank" rel="noreferrer" className="flex min-h-11 items-center font-bold text-mist-100 hover:text-brand-400">
                      {/* dir="auto" belongs on the element that truncates, not
                          on its parent. The ellipsis side is decided by the
                          box's own resolved direction, so "Сабрина Клининг"
                          inside an RTL row clipped at its head — the first
                          letters — rather than its tail. The anchor carried
                          the attribute and the span did not, which is exactly
                          what layout.test.ts scans for. */}
                      <span dir="auto" data-no-translate className="truncate">{t.name}</span>
                    </a>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <MethodBadge method="api" />
                      <Badge tone={t.permission_status === 'ok' ? 'good' : t.permission_status === 'manual_only' ? 'brand' : 'bad'}>
                        {PERMISSION_LABEL[t.permission_status]}
                      </Badge>
                      {!t.can_api_publish && <Badge tone="warn">אין הרשאת פרסום</Badge>}
                    </div>
                    {t.tasks.length > 0 && (
                      <p className="mt-0.5 truncate font-mono text-[11px] text-mist-500" dir="ltr">
                        {t.tasks.join(', ')}
                      </p>
                    )}
                  </div>
                  <Toggle checked={t.enabled} onChange={(v) => act(t.id, () => updateTarget(t.id, { enabled: v }))} label={`הפעל ${keep(t.name)}`} />
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card
          title={targets === null ? 'קבוצות' : `קבוצות (${groups.length})`}
          subtitle="מתפרסמות בסיוע דפדפן מקומי — לא דרך API רשמי"
          action={
            <Link href="/social/groups" className="inline-flex min-h-11 items-center text-sm font-bold text-brand-400">
              ניהול ←
            </Link>
          }
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <MethodBadge method="browser" />
            {targets !== null && <Badge tone="neutral">{activeGroupsHe(groups.filter((g) => g.enabled).length)}</Badge>}
            {targets === null && !error && <Skeleton className="h-5 w-28 rounded-full" />}
          </div>
          <p className="mt-2 text-sm leading-relaxed text-mist-300">
            Meta ביטלה את ה-Groups API באפריל 2024. לכן קבוצות מתפרסמות דרך חלון Chrome על המחשב שלכם, מהחשבון שלכם — לא דרך אינטגרציה
            רשמית של פייסבוק. ניהול הקבוצות, הסטטוסים והשגיאות נמצא במסך הקבוצות.
          </p>
        </Card>
      </div>
      {confirm.dialog}
    </SocialShell>
  );
}

/**
 * Hebrew counts one and two differently, so "1 פעילות" and "2 פעילות" are the
 * lines that tell an owner nobody read the screen. Same forms as the duals in
 * src/lib/social/time.ts; קבוצה is feminine, hence אחת / שתי.
 */
function activeGroupsHe(n: number): string {
  if (n === 0) return 'אין קבוצות פעילות';
  if (n === 1) return 'קבוצה אחת פעילה';
  if (n === 2) return 'שתי קבוצות פעילות';
  return `${n} קבוצות פעילות`;
}
