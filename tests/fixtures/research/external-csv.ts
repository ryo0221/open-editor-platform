import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  actionsCsv,
  aggregateCsv,
  participantsCsv,
  prepareResearchEdit,
  responsesCsv,
} from '@editor-platform/research-core';
import { sampleResearch } from '@editor-platform/research-core/sample';

// Writes the four CSV files with texts that a spreadsheet could take for formulas.
// `external-csv.py` then opens them with readers that this repository does not own.
const directory = process.argv[2];
if (!directory) throw new Error('Name the directory to write the CSV files to');

const risky = '=HYPERLINK("https://example.com","a\nb")';
const base = sampleResearch();
const [set] = base.questionSets;
const { after } = prepareResearchEdit(base, [
  {
    type: 'put',
    collection: 'participants',
    item: { id: 'P13', pseudonym: '=1+1', attributes: { department: '+営業' } },
  },
  {
    type: 'put',
    collection: 'responses',
    item: {
      key: 'R-13',
      participantId: 'P13',
      questionSetId: set!.id,
      answers: [
        { questionId: 'Q03', value: risky },
        { questionId: 'Q04', value: '@SUM(A1)' },
      ],
    },
  },
  {
    type: 'put',
    collection: 'actions',
    item: { ...base.actions[0]!, title: '-2+3 "引用"' },
  },
]);
const byDepartment = { ...after.namedViews[0]!, crossBy: { attribute: 'department' } };

mkdirSync(directory, { recursive: true });
for (const [name, text] of Object.entries({
  participants: participantsCsv(after),
  responses: responsesCsv(after),
  aggregate: aggregateCsv(after, byDepartment),
  actions: actionsCsv(after),
}))
  writeFileSync(join(directory, `${name}.csv`), text);
