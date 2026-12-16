import { defineKind } from '@editor-platform/artifact-kinds';
import { scheduleOperations } from './kind-operations';
import { createSchedule, isSchedule, type ScheduleDocument } from './model';

/** The Schedule kind. A new schedule takes the Host's time zone. */
export const scheduleKind = (timeZone: () => string) =>
  defineKind<ScheduleDocument>({
    kind: 'schedule',
    area: 'office',
    label: 'Schedule',
    icon: '◷',
    description: 'Plan events next to the work they belong to',
    creatable: true,
    create: (count) => ({ name: `Schedule ${count}`, content: createSchedule(timeZone()) }),
    validate: isSchedule,
    operations: scheduleOperations,
    display: {
      family: 'data',
      iconName: 'schedule',
      units: [{ id: 'event', label: { ja: '予定', en: 'event' }, at: '/events' }],
      unitOf: () => 'event',
    },
    hostInputs: [
      {
        name: 'timeZone',
        type: '() => string',
        required: true,
        description: "The Host's time zone (IANA name) a new schedule starts in",
        affects: ['create'],
      },
    ],
  });
