/*
 * "תגובה מהירה אחרי פוסט", MOUNTED AND MEASURED.
 *
 * ─── WHY THIS FILE EXISTS ────────────────────────────────────────────────
 *
 * Because nothing measured this card. It is drawn by LiveCampaignHero only
 * when BOTH `quickComment` and `onQuickCommentChange` are handed in, and the
 * two fixtures that render that hero — render-hero.tsx and mount-swiper.tsx —
 * pass neither. So the 40px tap-target sweep in dashboard-hero.test.ts, the
 * clipping sweep in russian-layout.test.ts and every height ceiling on this
 * screen were all silently vacuous about a card with a switch, a textarea, a
 * select and a paragraph that doubles in Russian.
 *
 * It is mounted BARE rather than inside the hero on purpose: this fixture is
 * about one card, and a hero around it would drag its buttons into any sweep
 * run here and make a failure ambiguous about which control was at fault.
 *
 * The width is the one the card really gets: the hero's padding inside the
 * page's, which at a 390px phone leaves it about 326px.
 */
import { createRoot } from 'react-dom/client';
import { QuickCommentCard } from '@/components/social/QuickCommentCard';

const params = new URLSearchParams(location.search);
/* The owner's own words, from the screenshot of 11.12.2026: a phone number
   and nothing else. Short on purpose — the field is sized for what people
   really write under a post, not for an essay. */
const text = params.get('text') ?? '☎️053-5257250';

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="social-theme" style={{ padding: 12 }}>
    <QuickCommentCard
      campaignName="קמפיין ערד"
      auto
      text={text}
      delaySeconds={8 * 3600}
      onSave={() => undefined}
    />
  </div>,
);
