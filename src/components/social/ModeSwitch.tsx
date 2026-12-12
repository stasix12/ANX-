'use client';

import { useEffect } from 'react';

import { useT } from '@/lib/social/i18n';
import { bootMode, MODES, setMode, useMode } from '@/lib/social/mode';

/**
 * כהה · בהיר
 *
 * "בהגדרות תשאיר כפתור / מצב כהה ומצב בהיר. הבהיר זה מה שהיה לפני."
 *
 * TWO REAL BUTTONS, not a toggle — and the same control the language switch
 * above it is, down to the `anxl-` classes. There are exactly two modes, both
 * words fit, and a customer should be able to see which one is on without
 * reading a switch's position. The one that is on carries aria-pressed, so a
 * screen reader says which it is.
 *
 * IT ALSO BOOTS THE STORED CHOICE, for the same reason LangSwitch does:
 * wherever this appears, the saved mode is applied on mount, so no screen has
 * to remember anything itself. The colours are already right before this runs
 * — the layout's inline script put them there — so what mounting fixes is
 * which of the two buttons reads as pressed.
 */
export function ModeSwitch({ className = '' }: { className?: string }) {
  const mode = useMode();
  const t = useT();

  useEffect(() => {
    bootMode();
  }, []);

  return (
    <div className={`anxl-wrap ${className}`.trim()} role="group" aria-label={t('בחירת מצב תצוגה')}>
      {MODES.map((m) => (
        <button
          key={m.code}
          type="button"
          onClick={() => setMode(m.code)}
          aria-pressed={mode === m.code}
          className="anxl-btn"
        >
          {t(m.he)}
        </button>
      ))}
    </div>
  );
}
