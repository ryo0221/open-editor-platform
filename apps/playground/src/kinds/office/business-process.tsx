import { BusinessProcessSurface } from '@editor-platform/business-process';
import { businessProcessKind } from '@editor-platform/business-process/kind';
import {
  assertProcessComparisonHistory,
  prepareProcessEdit,
} from '@editor-platform/business-process-core';
import { hostKind } from '../host-kind';
import { latestRecord } from '../surface-host';

export const businessProcessSurface = hostKind(businessProcessKind, {
  session: 'local',
  Surface: ({ host, content }) => (
    <BusinessProcessSurface
      content={content}
      inputs={host.inputs}
      readOnly={host.readOnly}
      select={host.select}
      prepareEdit={(edits) => {
        const command = prepareProcessEdit(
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
      assertProcessComparisonHistory(record.draft.content, record.versions);
    },
    restore(record, content) {
      assertProcessComparisonHistory(content, record.versions);
      return content;
    },
  },
});
