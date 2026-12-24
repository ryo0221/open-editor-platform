import type { EditorCommand } from '@editor-platform/editor-core';
import { ResearchSurface } from '@editor-platform/research';
import { researchKind } from '@editor-platform/research/kind';
import {
  prepareResearchEdit,
  staleEdit,
  type ResearchContent,
} from '@editor-platform/research-core';
import { downloadText } from '../../model';
import { hostKind } from '../host-kind';

/** The Playground shows a command's error in its banner, so a stale one says what to do. */
const readable = (command: EditorCommand<ResearchContent>): EditorCommand<ResearchContent> => ({
  ...command,
  apply(content) {
    try {
      return command.apply(content);
    } catch (error) {
      throw error instanceof Error && error.message === staleEdit
        ? new Error('内容が変わりました。もう一度操作してください')
        : error;
    }
  },
});

export const researchSurface = hostKind(researchKind, {
  session: 'local',
  Surface: ({ host, content }) => (
    <ResearchSurface
      content={content}
      inputs={host.inputs}
      readOnly={host.readOnly}
      prepareEdit={(edits) => {
        try {
          // The session is ahead of the shown content while several inputs are applied together.
          return prepareResearchEdit((host.session?.content ?? content) as ResearchContent, edits);
        } catch (error) {
          return { reason: error instanceof Error ? error.message : String(error) };
        }
      }}
      execute={(command) => host.execute(readable(command))}
      onSelection={([address]) =>
        address ? host.select(address.elementId, undefined, address.pageId) : host.select([])
      }
      onDownload={(name, text) => downloadText(name, text, 'text/csv')}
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
