// Test helper only (unit and browser tests): a small OWD format 2 definition.
import { type OwdDefinition } from './types';

/**
 * A small format 2 definition (the OWD approval-contract sample, ryo0221/open-workflow-definitions
 * test/approval-contract.test.mjs): verification + completion, then a confirmation and two
 * approvals with two separations of duties.
 */
export function formatTwoSample(): OwdDefinition {
  return structuredClone({
    format: 2,
    id: 'approval-sample',
    version: '1.0.0',
    title: '見本',
    purpose: '検証',
    phases: [
      {
        id: 'make',
        name: '作る',
        purpose: '作る',
        after: [],
        deliverables: ['draft'],
        acceptance: ['make.verified', 'make.done'],
        work: 'host',
      },
      {
        id: 'decide',
        name: '決める',
        purpose: '決める',
        after: ['make'],
        deliverables: ['decision'],
        acceptance: ['decide.checked', 'decide.finance', 'decide.legal'],
        work: 'external',
      },
    ],
    deliverables: [
      {
        id: 'draft',
        name: '下書き',
        form: '文書',
        outline: [{ heading: '本文', describe: '内容' }],
      },
      {
        id: 'decision',
        name: '判断',
        form: '文書',
        outline: [{ heading: '判断', describe: '内容' }],
      },
    ],
    roles: [
      { id: 'maker', name: '担当' },
      { id: 'owner', name: '責任者' },
      { id: 'finance', name: '財務' },
      { id: 'legal', name: '法務' },
    ],
    acceptance: [
      {
        id: 'make.verified',
        kind: 'verification',
        checkedBy: 'AI',
        target: 'draft',
        text: '形が合っている',
      },
      {
        id: 'make.done',
        kind: 'completion',
        checkedBy: '人',
        target: 'draft',
        text: '担当者が終えた',
        performers: { roles: ['maker'] },
      },
      {
        id: 'decide.checked',
        kind: 'confirmation',
        checkedBy: '人',
        target: 'decision',
        text: '確かめた',
        approvers: { roles: ['owner'] },
      },
      {
        id: 'decide.finance',
        kind: 'approval',
        checkedBy: '人',
        target: 'decision',
        text: '財務の承認',
        approvers: { roles: ['finance'] },
      },
      {
        id: 'decide.legal',
        kind: 'approval',
        checkedBy: '人',
        target: 'decision',
        text: '法務の承認',
        approvers: { roles: ['legal'] },
      },
    ],
    separations: [
      {
        id: 'decide.independent',
        type: 'distinct-persons',
        conditions: ['decide.finance', 'decide.legal'],
        applies: 'when-policy',
        text: '財務と法務を別人に',
      },
      {
        id: 'decide.not-maker',
        type: 'not-performer',
        conditions: ['decide.checked'],
        applies: 'always',
      },
    ],
  } as unknown as OwdDefinition);
}
