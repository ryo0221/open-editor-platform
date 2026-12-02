import { BusinessFinanceSurface } from '@editor-platform/business-finance';
import { businessFinanceKind } from '@editor-platform/business-finance/kind';
import { prepareFinanceEdit } from '@editor-platform/business-finance-core';
import { hostKind } from '../host-kind';

export const businessFinanceSurface = hostKind(businessFinanceKind, {
  session: 'local',
  Surface: ({ host, content }) => (
    <BusinessFinanceSurface
      content={content}
      inputs={host.inputs}
      readOnly={host.readOnly}
      prepareEdit={(edits) => {
        const command = prepareFinanceEdit(host.session?.content, edits);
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
  },
});
