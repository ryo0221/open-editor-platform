import { KpiTreeSurface } from '@editor-platform/kpi-tree';
import { kpiTreeKind } from '@editor-platform/kpi-tree/kind';
import { sampleTrialMetricId } from '@editor-platform/kpi-tree/sample';
import { assertKpiHistory, prepareKpiEdit } from '@editor-platform/kpi-tree-core';
import { hostKind } from '../host-kind';
import { latestRecord } from '../surface-host';
import { KpiPublicationPanel } from './kpi-publication-panel';

export const kpiTreeSurface = hostKind(kpiTreeKind, {
  session: 'local',
  Surface: ({ host, content }) => (
    <KpiTreeSurface
      content={content}
      inputs={host.inputs}
      readOnly={host.readOnly}
      trialMetricId={sampleTrialMetricId}
      onSelection={(id) => host.select(id)}
      renderPublication={(selection) => <KpiPublicationPanel selection={selection} host={host} />}
      prepareEdit={(edits) => {
        const command = prepareKpiEdit(
          host.session?.content,
          edits,
          (latestRecord(host) ?? host.active).versions,
        );
        return () => host.execute(command);
      }}
    />
  ),
  hooks: {
    comments: false,
    commentsButton: 'disabled',
    sharedSessions: false,
    flushBeforeReadOnly: true,
    nativeReuse: () => false,
    pendingInputs: { refusal: '入力を反映するか、Escで取り消してください。' },
    strictCapture: true,
    async beforeVersion(record) {
      assertKpiHistory(record.draft.content, record.versions);
    },
    restore(record, content) {
      assertKpiHistory(content, record.versions);
      return content;
    },
  },
});
