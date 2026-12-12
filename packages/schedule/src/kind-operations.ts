import type {
  KindOperations,
  OperationRequest,
  OperationSchema,
} from '@editor-platform/artifact-kinds/operations';
import { withCommandReads, type EditorCommand } from '@editor-platform/editor-core';
import {
  createEvent,
  removeEvent,
  scheduleLimits,
  setEventTime,
  shiftTime,
  updateEventText,
  type EventTime,
  type ScheduleDocument,
} from './model';
import { scheduleProposalDiff } from './proposal-diff';

/**
 * Schedule operations (docs/agent-operations-design.md K3, O3b): the Schedule's own event commands.
 * New events name their IDs (deterministic recheck). Times are wall times in the Schedule's zone,
 * or whole days for all-day events, as on screen. Everything else is the shared contract.
 */
const str = (maxLength: number) => ({ type: 'string' as const, maxLength });
const ID = str(scheduleLimits.idLength);
const WALL = str(16);
const declare = (
  id: string,
  title: string,
  properties: Record<string, OperationSchema>,
  required = Object.keys(properties),
) => ({
  id,
  version: '1.0.0',
  title,
  inputSchema: {
    type: 'object' as const,
    additionalProperties: false as const,
    required,
    properties,
  },
});
type Input = {
  id?: string;
  event?: string;
  title?: string;
  notes?: string;
  start?: string;
  end?: string;
  allDay?: boolean;
  days?: number;
  minutes?: number;
};
const reading = (cmd: EditorCommand<ScheduleDocument>, ids: string[]) =>
  withCommandReads(cmd, { content: ids });
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const WALL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** `start`/`end` as typed: days (end exclusive) for all-day events, wall times otherwise. */
function timeOf(d: ScheduleDocument, v: Input): EventTime {
  if (v.allDay) {
    if (!DAY_RE.test(v.start!) || !DAY_RE.test(v.end!))
      throw new Error('All-day events take dates as YYYY-MM-DD');
    return { kind: 'allDay', startDate: v.start!, endDateExclusive: v.end! };
  }
  if (!WALL_RE.test(v.start!) || !WALL_RE.test(v.end!))
    throw new Error('Timed events take wall times as YYYY-MM-DDTHH:mm');
  return { kind: 'timed', startLocal: v.start!, endLocal: v.end!, timeZone: d.timeZone };
}
const eventOf = (d: ScheduleDocument, id: string) => {
  const event = d.events.find((e) => e.id === id);
  if (!event) throw new Error(`no event ${id}`);
  return event;
};

export const scheduleOperations: KindOperations<ScheduleDocument> = {
  declarations: [
    declare(
      'event.add',
      'Add an event (wall times in the Schedule zone, or dates when all-day)',
      {
        id: ID,
        title: str(2048),
        start: WALL,
        end: WALL,
        allDay: { type: 'boolean' },
      },
      ['id', 'title', 'start', 'end'],
    ),
    declare('event.move', 'Move an event by days and minutes (wall time)', {
      event: ID,
      days: { type: 'integer', minimum: -3660, maximum: 3660 },
      minutes: { type: 'integer', minimum: -1440, maximum: 1440 },
    }),
    declare(
      'event.set-text',
      'Rename an event or change its notes',
      { event: ID, title: str(2048), notes: str(scheduleLimits.notesBytes) },
      ['event'],
    ),
    declare('event.delete', 'Delete an event', { event: ID }),
  ],
  adapter: {
    checkInput: (operation, input, content) => {
      const v = input as Input;
      if (operation === 'event.add' && content.events.some((e) => e.id === v.id))
        return [`event ${v.id} exists`];
      if (operation === 'event.set-text' && v.title === undefined && v.notes === undefined)
        return ['name a title or notes'];
      if (operation === 'event.move' && !v.days && !v.minutes) return ['nothing to move'];
      return [];
    },
    command: (operation, input) => {
      const v = input as Input;
      switch (operation) {
        case 'event.add':
          // The time is resolved against the Schedule at apply time (its zone), then createEvent
          // runs the Schedule's own checks.
          return {
            ...createEvent({ id: v.id, title: v.title, time: placeholderTime }),
            apply: (d: ScheduleDocument) =>
              createEvent({ id: v.id, title: v.title, time: timeOf(d, v) }).apply(d),
          };
        case 'event.move':
          return reading(
            {
              ...setEventTime(v.event!, placeholderTime),
              apply: (d: ScheduleDocument) =>
                setEventTime(
                  v.event!,
                  shiftTime(eventOf(d, v.event!).time, v.days!, v.minutes!),
                ).apply(d),
            },
            [v.event!],
          );
        case 'event.set-text':
          return reading(
            updateEventText(v.event!, {
              ...(v.title !== undefined ? { title: v.title } : {}),
              ...(v.notes !== undefined ? { notes: v.notes } : {}),
            }),
            [v.event!],
          );
        case 'event.delete':
          return reading(removeEvent(v.event!), [v.event!]);
        default:
          throw new Error(`unknown operation ${operation}`);
      }
    },
  },
  review: scheduleProposalDiff,
  conformance: {
    content: () => ({
      schemaVersion: 1,
      timeZone: 'Asia/Tokyo',
      events: [
        {
          id: 'kickoff',
          title: 'Kickoff',
          notes: '',
          time: {
            kind: 'timed',
            startLocal: '2026-12-14T10:00',
            endLocal: '2026-12-14T11:00',
            timeZone: 'Asia/Tokyo',
          },
          conference: 'none',
          links: [],
        },
      ],
      lanes: [],
    }),
    operations: [
      op('event.add', {
        id: 'review',
        title: 'Review',
        start: '2026-12-15T14:00',
        end: '2026-12-15T15:00',
      }),
      op('event.move', { event: 'kickoff', days: 1, minutes: 30 }),
      op('event.set-text', { event: 'kickoff', title: 'Kickoff (agent)' }),
    ],
    outside: {
      exempt: 'Schedule offers no content.patch; every change goes through its event operations',
    },
    example: (d, selected) => {
      const event = d.events.find((e) => selected.includes(e.id)) ?? d.events[0];
      if (!event) return undefined;
      return {
        summary: `Move ${event.title} one day later.`,
        operations: [op('event.move', { event: event.id, days: 1, minutes: 0 })],
      };
    },
  },
};
/** Only for the command's name and label; apply always resolves the real time. */
const placeholderTime: EventTime = {
  kind: 'allDay',
  startDate: '2000-01-01',
  endDateExclusive: '2000-01-02',
};
function op(id: string, input: Input): OperationRequest {
  return { id, version: '1.0.0', input };
}
