import { roundingHost } from './scripts/dev/round-host.mjs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { officeMermaidHtml } from './scripts/dev/office-mermaid-html.mjs';
import { fileURLToPath } from 'node:url';
import { privateVideoBuild } from './scripts/dev/private-video.mjs';
import { dependencySecurity } from './scripts/dev/dependency-security.mjs';
import { cadDevelopmentKernel } from './scripts/dev/cad-kernel.mjs';
import { femDevelopmentMesher } from './scripts/dev/fem-mesher.mjs';
import { simulationReferenceHost } from './scripts/dev/simulation-host.mjs';
import { designAiHost } from './scripts/dev/design-ai-host.mjs';
import { playgroundMangaSample } from './scripts/dev/playground-manga.mjs';
export default defineConfig({
  root: 'apps/playground',
  plugins: [
    react(),
    {
      // The development server serves unbundled sources. Keep the ordinary library in
      // the initial module graph, but avoid loading every editor on a direct invitation.
      // NormalHost still validates the route and decides what the user may open.
      name: 'video-invitation-entry',
      apply: 'serve',
      transformIndexHtml: {
        order: 'pre',
        handler(html, context) {
          if (context.path !== '/index.html') return;
          const search = new URLSearchParams(context.originalUrl?.split('?')[1]);
          if (!search.get('videoCollaboration') || search.has('privateEditor')) return;
          return html.replace('src="/src/main.tsx"', 'src="/src/video-collaboration/invitation.tsx"');
        },
      },
    },
    officeMermaidHtml(),
    privateVideoBuild(),
    dependencySecurity(),
    cadDevelopmentKernel(),
    femDevelopmentMesher(),
    simulationReferenceHost(),
    designAiHost(),
    roundingHost(),
    playgroundMangaSample(),
  ],
  worker: { format: 'es', plugins: () => [dependencySecurity('worker')] },
  // Resolve sanitizer/math dependencies separately so the existing public security pins
  // apply to emitted Mermaid code instead of upstream's bundled older copies.
  resolve: {
    alias: [
      {
        find: /^mermaid$/,
        replacement: fileURLToPath(
          new URL('./node_modules/mermaid/dist/mermaid.core.mjs', import.meta.url),
        ),
      },
    ],
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/collaboration-api': 'http://127.0.0.1:4180' },
  },
  preview: { proxy: { '/collaboration-api': 'http://127.0.0.1:4180' } },
  // Prebundle lazy PDF/Office entries before the first import/export. Otherwise
  // a cold dev server can reload an already-open editor when discovering them.
  optimizeDeps: {
    include: [
      'pdfjs-dist/legacy/build/pdf.mjs',
      'prosemirror-collab',
      'prosemirror-transform',
      'saxes',
      '@resvg/resvg-wasm',
      'docx',
      'pptxgenjs',
    ],
  },
  build: {
    rollupOptions: {
      treeshake: false,
      input: {
        creativeProduction: fileURLToPath(
          new URL('./apps/playground/creative-production.html', import.meta.url),
        ),
        storyTimeline: fileURLToPath(
          new URL('./apps/playground/story-timeline.html', import.meta.url),
        ),
        storyBoard: fileURLToPath(new URL('./apps/playground/story-board.html', import.meta.url)),
        settingDesign: fileURLToPath(
          new URL('./apps/playground/setting-design.html', import.meta.url),
        ),
        creativeDesign: fileURLToPath(
          new URL('./apps/playground/creative-design.html', import.meta.url),
        ),
        collaboration: fileURLToPath(
          new URL('./apps/playground/collaboration.html', import.meta.url),
        ),
        templates: fileURLToPath(new URL('./apps/playground/template-host.html', import.meta.url)),
        playground: fileURLToPath(new URL('./apps/playground/index.html', import.meta.url)),
        referenceHost: fileURLToPath(
          new URL('./apps/playground/reference-host.html', import.meta.url),
        ),
        estimateHost: fileURLToPath(
          new URL('./apps/playground/estimate-host.html', import.meta.url),
        ),
        analysisHost: fileURLToPath(
          new URL('./apps/playground/analysis-host.html', import.meta.url),
        ),
        graphHost: fileURLToPath(new URL('./apps/playground/graph-host.html', import.meta.url)),
        workflowDefinitionHost: fileURLToPath(
          new URL('./apps/playground/workflow-definition-host.html', import.meta.url),
        ),
        embed: fileURLToPath(new URL('./apps/playground/embed.html', import.meta.url)),
        cadHost: fileURLToPath(new URL('./apps/playground/cad-host.html', import.meta.url)),
        scheduleHost: fileURLToPath(
          new URL('./apps/playground/schedule-host.html', import.meta.url),
        ),
        externalSourcesHost: fileURLToPath(
          new URL('./apps/playground/external-sources-host.html', import.meta.url),
        ),
        officeMermaid: fileURLToPath(
          new URL('./apps/playground/office-mermaid.html', import.meta.url),
        ),
      },
    },
    outDir: '../../dist',
    emptyOutDir: true,
  },
});
