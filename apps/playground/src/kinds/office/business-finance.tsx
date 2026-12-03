import { BusinessFinanceSurface } from '@editor-platform/business-finance';
import { businessFinanceKind } from '@editor-platform/business-finance/kind';
import { prepareFinanceEdit } from '@editor-platform/business-finance-core';
import { hostKind } from '../host-kind';
import { FinancePublicationPanel } from './finance-publication-panel';
import { ProcessAdoption } from './process-adoption';
import { ProcessInvestment } from './process-investment';

export const businessFinanceSurface = hostKind(businessFinanceKind, {
  session: 'local',
  Surface: ({ host, content }) => (
    <BusinessFinanceSurface
      content={content}
      inputs={host.inputs}
      readOnly={host.readOnly}
      relatedAnalysis={
        <>
          <ProcessAdoption key={`adopt/${host.active.id}`} host={host} content={content} />
          <FinancePublicationPanel key={`publish/${host.active.id}`} host={host} />
          <ProcessInvestment
            key={`${host.active.id}/${content.money.currency}`}
            host={host}
            currency={content.money.currency}
          />
        </>
      }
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
