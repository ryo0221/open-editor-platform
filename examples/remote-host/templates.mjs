// Single Host catalog shared by the browser registry, isolation and MCP.
// A new entry receives only the light budget until explicitly qualified.
export const catalog = Object.freeze(
  [
    { kind: 'document' },
    { kind: 'slide' },
    { kind: 'schedule' },
    { kind: 'estimate' },
    { kind: 'ladder' },
    { kind: 'design', jobClass: 'heavy' },
    { kind: 'animation', jobClass: 'heavy' },
    { kind: 'factory', jobClass: 'heavy' },
  ].map(Object.freeze),
);
export const templates = catalog.map((entry) => entry.kind);
export const classFor = (kind, entries = catalog) =>
  entries.find((entry) => entry.kind === kind)?.jobClass === 'heavy' ? 'heavy' : 'light';
