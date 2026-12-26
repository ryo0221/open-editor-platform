import { createRoot } from 'react-dom/client';
import { NormalHost } from './private-video/NormalHost';
import { ReferencePlayground } from './shared-host';
import './styles.css';
createRoot(document.getElementById('root')!).render(
  <NormalHost ReferencePlayground={ReferencePlayground} />,
);
