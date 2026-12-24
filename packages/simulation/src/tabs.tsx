import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

/**
 * The one way this package and its Hosts switch between parts of a panel. The tabs are one stop
 * of the Tab key (the arrow keys move between them), and a part that is not chosen is away from
 * the eye, from the keyboard and from assistive technology alike.
 */
export interface TabChoice<T extends string = string> {
  id: T;
  label: string;
}
export function TabStrip<T extends string>({
  label,
  tabs,
  chosen,
  onChoose,
}: {
  label: string;
  tabs: TabChoice<T>[];
  chosen: T;
  onChoose: (id: T) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent, index: number) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    const to =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tabs.length - 1
          : step === undefined
            ? undefined
            : (index + step + tabs.length) % tabs.length;
    if (to === undefined) return;
    event.preventDefault();
    onChoose(tabs[to]!.id);
    strip.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  };
  return (
    <div ref={strip} className="simulation-tabs" role="tablist" aria-label={label}>
      {tabs.map((t, i) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === chosen}
          tabIndex={t.id === chosen ? 0 : -1}
          onClick={() => onChoose(t.id)}
          onKeyDown={(event) => move(event, i)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** What a part that is not the chosen one carries: hidden, and nothing in it takes the focus. */
export const awayProps = (away: boolean) => ({ hidden: away, inert: away });

export interface TabPanel extends TabChoice {
  /** Told whether it is the one shown, so a costly part can draw only then. */
  content: (shown: boolean) => ReactNode;
}
/** Parts shown one at a time. Every part stays mounted: what is typed in one is kept. */
export function TabPanels({
  label,
  tabs,
  className,
}: {
  label: string;
  tabs: TabPanel[];
  className?: string;
}) {
  const [picked, setPicked] = useState(tabs[0]?.id);
  const chosen = tabs.some((t) => t.id === picked) ? picked! : (tabs[0]?.id ?? '');
  return (
    <>
      {tabs.length > 1 && (
        <TabStrip label={label} tabs={tabs} chosen={chosen} onChoose={setPicked} />
      )}
      {tabs.map((t) => (
        <div
          key={t.id}
          className={className}
          role="tabpanel"
          aria-label={t.label}
          {...awayProps(t.id !== chosen)}
        >
          {t.content(t.id === chosen)}
        </div>
      ))}
    </>
  );
}
