import {
  CONTRACT_VERSION,
  DISPLAY_ADDON,
  type DisplayAddonDeclaration,
} from '@editor-platform/extension-contract';

/**
 * An external Editor's deliverable display (docs/deliverable-display-design.md section 5): a task
 * list kind whose package declares `display@0-draft` with one unit (tasks), an image preview and a
 * display module. The module is ordinary package code: a Host runs it only in the isolated display
 * runtime, never in its own process.
 */
export interface TaskList {
  tasks: { id: string; title: string; done: boolean }[];
}
export const TASK_LIST_KIND = 'example.tasks';

export function isTaskList(value: unknown): value is TaskList {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const tasks = (value as TaskList).tasks;
  return (
    Object.keys(value).length === 1 &&
    Array.isArray(tasks) &&
    tasks.length <= 500 &&
    new Set(tasks.map((t) => t?.id)).size === tasks.length &&
    tasks.every(
      (t) =>
        !!t &&
        typeof t.id === 'string' &&
        /^[a-z0-9-]{1,40}$/.test(t.id) &&
        typeof t.title === 'string' &&
        t.title.length <= 200 &&
        typeof t.done === 'boolean',
    )
  );
}

/** The display module: plain ES module source, as it ships in the package. */
export const TASK_LIST_DISPLAY_MODULE = `
const byId = (list) => new Map(list.map((t) => [t.id, t]));
export function review(before, after) {
  const was = byId(before.tasks), now = byId(after.tasks), changes = [];
  for (const [id, t] of now) {
    const old = was.get(id);
    if (!old) changes.push({ domain: 'example.tasks', kind: 'added', elementId: id, elementLabel: t.title, property: '' });
    else {
      if (old.title !== t.title) changes.push({ domain: 'example.tasks', kind: 'text', elementId: id, elementLabel: t.title, property: 'title', before: old.title, after: t.title });
      if (old.done !== t.done) changes.push({ domain: 'example.tasks', kind: 'field', elementId: id, elementLabel: t.title, property: 'done', before: old.done, after: t.done });
    }
  }
  for (const [id, t] of was)
    if (!now.has(id)) changes.push({ domain: 'example.tasks', kind: 'removed', elementId: id, elementLabel: t.title, property: '' });
  const order = (list, keep) => list.map((t) => t.id).filter((id) => keep.has(id)).join('|');
  if (order(before.tasks, now) !== order(after.tasks, was))
    changes.push({ domain: 'example.tasks', kind: 'order', elementId: '', property: 'tasks' });
  return { changes, view: [], fallback: [] };
}
export function outline(content, locale) {
  const done = content.tasks.filter((t) => t.done).length;
  const head = locale === 'ja'
    ? 'タスク ' + content.tasks.length + '件（完了 ' + done + '件）'
    : content.tasks.length + ' tasks (' + done + ' done)';
  return [head, ...content.tasks.slice(0, 5).map((t) => (t.done ? '✓ ' : '・') + t.title)];
}
const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function image(content) {
  const rows = content.tasks.slice(0, 8);
  const body = rows.map((t, i) =>
    '<rect x="4" y="' + (6 + i * 18) + '" width="10" height="10" fill="' + (t.done ? '#2f855a' : 'none') + '" stroke="#2d3748"/>' +
    '<text x="20" y="' + (15 + i * 18) + '" font-size="11">' + escape(t.title) + '</text>').join('');
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 ' + (12 + rows.length * 18) + '"><title>' + content.tasks.length + ' tasks</title>' + body + '</svg>';
}
`;

/** The `display@0-draft` declaration, given the module's hash (computed by the trusted build). */
export function taskListDisplay(moduleSha256: string): DisplayAddonDeclaration {
  return {
    version: DISPLAY_ADDON,
    family: 'data',
    iconName: 'data',
    units: [{ id: 'task', label: { ja: 'タスク', en: 'task' }, at: '/tasks' }],
    preview: { capability: 'image' },
    module: { entry: 'display.js', sha256: moduleSha256, exports: ['review', 'outline', 'image'] },
  };
}

/** The package as a Host receives it (UI entry left empty here; the display needs none of it). */
export function taskListPackage(moduleSha256: string) {
  return {
    entry: 'ui.js',
    files: [
      { path: 'ui.js', bytes: new TextEncoder().encode('export function definition() {}') },
      { path: 'display.js', bytes: new TextEncoder().encode(TASK_LIST_DISPLAY_MODULE) },
    ],
    manifest: {
      contractVersion: CONTRACT_VERSION,
      id: TASK_LIST_KIND,
      version: '0.0.1',
      artifactKind: TASK_LIST_KIND,
      schemaVersion: 1,
      capabilities: ['local-edit'],
      permissions: ['artifact:read', 'artifact:write'],
      licenseNotices: ['Prototype; repository license terms remain unchanged.'],
      addons: { display: taskListDisplay(moduleSha256) },
    },
  } as const;
}
