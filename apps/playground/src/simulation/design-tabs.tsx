import { TabPanels, type TabPanel } from '@editor-platform/simulation/tabs';

/**
 * The design side of the analysis panel, one part at a time (requirement, run, history), on the
 * package's own tabs: every part stays mounted, and a part is told whether it is the one shown.
 */
export type DesignTab = TabPanel;
export function DesignTabs({ tabs }: { tabs: DesignTab[] }) {
  return <TabPanels label="設計の切り替え" tabs={tabs} className="simulation-design" />;
}
