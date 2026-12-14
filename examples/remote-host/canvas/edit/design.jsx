import { DesignSurface } from '@editor-platform/design';
import { useState } from 'react';
import { bind } from './host.jsx';

export const mount = bind(function Design(props) {
  const [workspace, setWorkspace] = useState('manga');
  return (
    <DesignSurface
      {...props}
      labels={{
        'このHostでは提案の採用を接続していません。':
          'AI の案を採用・拒否するには、承認待ちの提案の確認画面を開いてください。',
      }}
      workspace={workspace}
      onWorkspaceRequest={setWorkspace}
      inkInput
    />
  );
});
