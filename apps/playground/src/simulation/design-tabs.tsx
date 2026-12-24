import { useState, type ReactNode } from 'react';

/**
 * The design side of the analysis panel, one part at a time (requirement, run, history). Every
 * part stays mounted, so text typed in one is kept while another is looked at; a part is told
 * whether it is the one shown, so a costly one can draw only then.
 */
export interface DesignTab {
  id: string;
  label: string;
  content: (shown: boolean) => ReactNode;
}
export function DesignTabs({ tabs }: { tabs: DesignTab[] }) {
  const [chosen, setChosen] = useState(tabs[0]?.id);
  const shown = tabs.some((t) => t.id === chosen) ? chosen : tabs[0]?.id;
  return (
    <>
      {tabs.length > 1 && (
        <div className="simulation-tabs" role="tablist" aria-label="設計の切り替え">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={t.id === shown}
              onClick={() => setChosen(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      {tabs.map((t) => (
        <div
          key={t.id}
          className="simulation-design"
          role="tabpanel"
          aria-label={t.label}
          hidden={t.id !== shown}
        >
          {t.content(t.id === shown)}
        </div>
      ))}
    </>
  );
}
