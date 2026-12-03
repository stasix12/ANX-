'use client';

import { useEffect, useState } from 'react';
import { t } from '@/lib/social/i18n';
import Link from 'next/link';
import { listRecentPosts } from '@/lib/social/client';
import type { Post } from '@/lib/social/types';
import { Card } from './ui';
import { LibraryStrip } from './LibraryStrip';

/**
 * "התחילו מפוסט שכבר יש לכם" — the library, inside the campaign flow.
 *
 * WHY IT EXISTS. "+ קמפיין חדש" opens this editor, and the editor opens
 * empty: an internal name, an empty text box, an empty link, an empty media
 * area. The owner has a library full of posts they have published dozens of
 * times and was being asked to type it all again — "בתוך הקמפיינים אני רוצה
 * שיהיה את ספריית התוכן שלי שאני לוחץ וזה ממלא כבר הכל".
 *
 * WHAT IT DOES NOT DO is open the old post. Tapping one COPIES its content
 * into the form in front of them — text, pictures, link, button, language,
 * variants — and the post they started from is not touched. That distinction
 * is the whole safety of it: a campaign editor that quietly edited last
 * month's post would change what is already scheduled somewhere else.
 *
 * IT REMOVES ITSELF the moment there is anything to lose. A form with a title
 * or text in it is work in progress, and a row of thumbnails whose job is to
 * overwrite the form has no business sitting above it.
 */
export function StartFromLibrary({ onPick, hidden }: { onPick: (post: Post) => void; hidden: boolean }) {
  const [posts, setPosts] = useState<Post[] | null>(null);

  useEffect(() => {
    if (hidden) return;
    let alive = true;
    listRecentPosts()
      .then((p) => {
        if (alive) setPosts(p);
      })
      /* A picker that cannot load is a shortcut that is missing, not an error
         worth a red banner over an editor that works perfectly without it. */
      .catch(() => {
        if (alive) setPosts([]);
      });
    return () => {
      alive = false;
    };
  }, [hidden]);

  if (hidden) return null;
  /* Nothing to offer: a brand-new account has an empty library, and an empty
     card telling them so is furniture above the form they came to fill. */
  if (posts?.length === 0) return null;

  return (
    <Card
      title={t('התחילו מפוסט שכבר יש לכם')}
      subtitle={t('לחיצה ממלאת את הטופס — הטקסט, התמונות, הקישור והכפתור. הפוסט המקורי לא משתנה.')}
      action={
        <Link href="/social/library" className="inline-flex min-h-11 items-center px-2 text-sm font-bold text-brand-400">
          {t('כל הספרייה')}
        </Link>
      }
    >
      {/* ONE STRIP, TWO CALLERS — see LibraryStrip. The campaigns screen's
          posts sheet draws the same covers for the same gesture, and markup
          copied for a second context is how two screens start disagreeing
          about what a post looks like. */}
      <LibraryStrip posts={posts} onPick={onPick} />
    </Card>
  );
}
