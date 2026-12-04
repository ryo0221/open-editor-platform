import { assertReferenceItems, projectLiveFigure } from '@editor-platform/artifact-references';
import {
  LiveReferenceTools,
  ReferenceWarnings,
  type LiveReferenceConnection,
  useReferenceItems,
  type ReferenceSurfaceProps,
} from '@editor-platform/artifact-references/react';
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { EditorExportGuardContext, EditorInputsContext } from '@editor-platform/editor-ui';
import './styles.css';
import {
  captureSlideCitations,
  displaySlideCitations,
  drawnCitationObject,
  slideCitationObjects,
  type SlideCitationConnection,
  type SlideCitationDrawing,
} from './citation-capture';
import { SlideCitationInsertTools } from './citation-insert';
import { flushSync } from 'react-dom';
import { FileText } from 'lucide-react';
import { canonicalJson, deepFreeze, isDeepFrozen, newId } from '@editor-platform/artifact-core';
import type { PlayableAnimationEmbed } from '@editor-platform/animation-core/v2';
import {
  AnimationChoiceDialog,
  AnimationPreviewDialog,
  type SlideAnimationProps,
} from './animation';
import {
  type EditorCommand,
  type ShapeKind,
  type Bounds,
  type Region,
  type ElementAddress,
} from '@editor-platform/editor-core';
import {
  EditorLayout,
  EditorWordingProvider,
  editorUiWording,
  useWording,
  type EditorLayoutProps,
  type EditorWordingProps,
} from '@editor-platform/editor-ui';
import { slideWording } from './wording';
import {
  CanvasStage,
  DrawingView,
  canvasUiWording,
  initialCanvasView,
  type CanvasView,
  type CanvasTarget,
} from '@editor-platform/canvas-ui';
import {
  slideLiveReference,
  updateObject,
  insertSlideCitation,
  changeSlideCitation,
  patchObjects,
  transformObjects,
  slidePaintOrder,
  slideDrawing,
  isDeck,
  hasSlideReuse,
  placeSlideAnimation,
  replaceSlideAnimation,
  type Slide,
  type SlideContent,
  type SlideObject,
  type ChartSnapshot,
} from './model';
import { SlideLiveDrawing } from './live-references';
import { SharedReferenceActions } from './shared-reference-actions';
import { objectActions, pageActions } from './view-actions';
import { exportSlides, type SlideOutput } from './view-export';
import { SlideExportDialog, type SlideExportDialogOpening } from './view-export-dialog';
import { SlideInspector } from './view-inspector';
import { SlideNavigator } from './view-navigator';
import { SlidePresentation } from './view-presentation';
import { useSlideInputGuard } from './view-input';
import { SlideDocumentDialog, type SlideDocumentHost } from './view-from-document';
import type { SlideEditing } from './view-shared';
import { animationReuseReason, SlideStatus, SlideToolbar } from './view-toolbar';
const SlidePptxDialog = lazy(() =>
  import('@editor-platform/office-export-ui/slide').then((m) => ({ default: m.SlidePptxDialog })),
);
type SlideCanvasTarget = SlideObject & CanvasTarget;
const canvasTargets = new WeakMap<SlideObject, { index: number; target: SlideCanvasTarget }>();
function canvasTarget(object: SlideObject, index: number): SlideCanvasTarget {
  const immutable = isDeepFrozen(object),
    cached = immutable ? canvasTargets.get(object) : undefined;
  if (cached?.index === index) return cached.target;
  const target: SlideCanvasTarget = {
    ...object,
    textDrawing: slideDrawing(object),
    parentId: object.groupId,
    label: `${object.type} object ${index + 1}`,
    editableText:
      !object.liveQuote && !object.citation && (object.type === 'text' || object.type === 'shape'),
    hitBox: object.type === 'text',
    container: object.type === 'group',
  };
  if (immutable) canvasTargets.set(object, { index, target: deepFreeze(target) });
  return target;
}
// The target carries the native fields as well as transient drag geometry, so
// this renderer does not close over a changing Slide or an object lookup table.
function renderCanvasTarget(target: CanvasTarget) {
  return <DrawingView drawing={slideDrawing(target as SlideCanvasTarget)} />;
}
export interface SlideSurfaceProps
  extends ReferenceSurfaceProps,
    SlideAnimationProps,
    EditorWordingProps {
  content: SlideContent;
  execute: (cmd: EditorCommand<SlideContent>) => void | boolean;
  onCitationProposal?(command: EditorCommand<SlideContent>, label: string): void;
  sharedReferences?: boolean;
  select: (ids: string | string[], region?: Region, pageId?: string) => void;
  dataSnapshots?: ChartSnapshot[];
  readOnly?: boolean;
  /** Shared sessions can present, but cannot edit slide motion. */
  sharedEditing?: boolean;
  documentConversion?: SlideDocumentHost;
  layout?: Partial<EditorLayoutProps>;
  focusAddress?: ElementAddress;
  /** The Host's citation resolver for cross-artifact citations (schema 4 objects). */
  citations?: SlideCitationConnection;
}
/** Selects the slide containing a newly focused element address (or the addressed slide). */
function useFocusAddress(
  focusAddress: ElementAddress | undefined,
  slides: Slide[],
  setActiveId: (id: string) => void,
  setSelected: (ids: string[]) => void,
) {
  const lastFocus = useRef<ElementAddress | undefined>(undefined);
  useLayoutEffect(() => {
    if (!focusAddress || lastFocus.current === focusAddress) return;
    const page = slides.find(
      (p) =>
        (!focusAddress.pageId || p.id === focusAddress.pageId) &&
        (p.id === focusAddress.elementId || p.objects.some((o) => o.id === focusAddress.elementId)),
    );
    if (!page) return;
    lastFocus.current = focusAddress;
    setActiveId(page.id);
    setSelected(page.id === focusAddress.elementId ? [] : [focusAddress.elementId]);
  }, [focusAddress, slides]);
}
/**
 * What each citation object draws, resolved for display through the Host and verified (an image's
 * pixels decoded). Resolved again when the deck or the connection changes, or the Host says access
 * or retention changed; until then, an object that is not resolved shows the placeholder.
 */
function useSlideCitationDrawings(
  content: SlideContent,
  citations: SlideCitationConnection | undefined,
) {
  const [drawings, setDrawings] = useState(new Map<string, SlideCitationDrawing>());
  const [revision, setRevision] = useState(0);
  useEffect(() => citations?.resolver.subscribe(() => setRevision((n) => n + 1)), [citations]);
  useEffect(() => {
    // Held values are dropped first: nothing older is drawn while resolving again.
    setDrawings(new Map());
    if (!citations || !slideCitationObjects(content).length) return;
    const controller = new AbortController();
    displaySlideCitations(content, citations, controller.signal).then(
      (next) => !controller.signal.aborted && setDrawings(next),
      () => undefined,
    );
    return () => controller.abort();
  }, [content, citations, revision]);
  return drawings;
}
/** Reference projections of every slide's objects, grouped by page and object ID. */
function useProjectedObjects(
  content: SlideContent,
  references: ReferenceSurfaceProps['references'],
) {
  const projectedObjects = useReferenceItems(
    content.slides.flatMap((s) => s.objects),
    references,
  );
  let projectionOffset = 0;
  return new Map(
    content.slides.map((page) => {
      const items = projectedObjects.slice(
        projectionOffset,
        projectionOffset + page.objects.length,
      );
      projectionOffset += page.objects.length;
      return [page.id, new Map(items.map((o) => [o.id, o]))];
    }),
  );
}
/** Layer callbacks with stable identities that always call the latest surface actions. */
function useStableLayerActions(actions: {
  choose(next: string[]): void;
  patch(id: string, patch: Partial<SlideObject>): void;
}) {
  const layerActions = useRef(actions);
  useLayoutEffect(() => {
    layerActions.current = actions;
  });
  return useMemo(
    () => ({
      choose: (next: string[]) => layerActions.current.choose(next),
      patch: (id: string, patch: Partial<SlideObject>) => layerActions.current.patch(id, patch),
    }),
    [],
  );
}
/** Validates the command result before the Host executes it; reports failures on the surface. */
function checkedApply(
  content: SlideContent,
  readOnly: boolean,
  execute: SlideSurfaceProps['execute'],
  setError: (message: string) => void,
) {
  return (cmd: EditorCommand<SlideContent>) => {
    if (readOnly) return false;
    const checked: EditorCommand<SlideContent> = {
      ...cmd,
      apply(current) {
        const next = cmd.apply(current);
        // isDeck also refuses an over-budget reference closure; report that limit first.
        if (
          Array.isArray(next?.slides) &&
          next.slides.every((page) => Array.isArray(page?.objects))
        )
          assertReferenceItems(next.slides.flatMap((page) => page.objects));
        if (!isDeck(next)) throw Error('Invalid Slide content or retained Animation');
        return next;
      },
    };
    try {
      if (!checked.readonlyInput) checked.apply(content);
      if (execute(checked) === false) return false;
      setError('');
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
}
/** A ref that always holds the value of the latest render. */
function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}
/** Toolbar insertion and reference-capture choices. */
function useSlideTools() {
  const [reference, setReference] = useState('selection'),
    [inserting, setInserting] = useState<ShapeKind>(),
    [repeat, setRepeat] = useState(false);
  return { reference, setReference, inserting, setInserting, repeat, setRepeat };
}
/** Navigator tab and dragged slide, kept by the surface across navigator renders. */
function useNavigatorState() {
  const [tab, setTab] = useState<'pages' | 'layers'>('pages'),
    dragged = useRef('');
  return { tab, setTab, dragged };
}
/** Open state of the animation, PPTX export and presentation overlays. */
function useSlideOverlays() {
  const [pptxOpen, setPptxOpen] = useState(false);
  const [exportOpening, setExportOpening] = useState<SlideExportDialogOpening>();
  const [animationChoice, setAnimationChoice] = useState<AnimationChoiceState>();
  const [animationPreview, setAnimationPreview] = useState<PlayableAnimationEmbed>();
  const [presentation, setPresentation] = useState<{
    pageId?: string;
    trigger: HTMLButtonElement;
    menuTrigger?: HTMLButtonElement | null;
  }>();
  return {
    pptxOpen,
    setPptxOpen,
    exportOpening,
    setExportOpening,
    animationChoice,
    setAnimationChoice,
    animationPreview,
    setAnimationPreview,
    presentation,
    setPresentation,
  };
}
type SlideOverlayState = ReturnType<typeof useSlideOverlays>;
/** Raster/PDF export and the saved-animation chooser of the surface toolbar and inspector. */
function surfaceCommands(
  { slide, setError }: SlideEditing,
  context: {
    guardExport(): void;
    inputs: Parameters<typeof exportSlides>[1];
    exportState: Parameters<typeof exportSlides>[0];
    animationSources: SlideAnimationProps['animationSources'];
    setAnimationChoice(choice: AnimationChoiceState): void;
  },
) {
  const { guardExport, inputs, exportState, animationSources } = context;
  async function exportOutput(output: SlideOutput, lifecycle?: Parameters<typeof exportSlides>[3]) {
    guardExport();
    flushSync(() => inputs?.flush());
    guardExport();
    await exportSlides(exportState, inputs, output, { ...lifecycle, beforeDownload: guardExport });
  }
  async function output(format: 'svg' | 'png', scope: string, scale: number) {
    try {
      await exportOutput({ format, scope, scale });
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const chooseAnimation = (current?: SlideObject) => {
    if (!animationSources) return;
    try {
      flushSync(() => inputs?.flush());
      if (hasSlideReuse(exportState.current.content)) throw Error(animationReuseReason);
      if (!slide) throw Error('先にスライドを作成してください。');
      context.setAnimationChoice({
        pageId: slide.id,
        ...(current ? { objectId: current.id, current: current.animation } : {}),
      });
    } catch (error) {
      setError(String(error));
    }
  };
  return { output, exportOutput, chooseAnimation };
}
interface AnimationChoiceState {
  pageId: string;
  objectId?: string;
  current?: PlayableAnimationEmbed;
}
const wordingSets = [editorUiWording, canvasUiWording, slideWording];
/** The Slide Surface. `locale` and `labels` choose its visible wording. */
export function SlideSurface({ locale, labels, ...props }: SlideSurfaceProps) {
  return (
    <EditorWordingProvider locale={locale} sets={wordingSets} labels={labels}>
      <SlideSurfaceEditor {...props} />
    </EditorWordingProvider>
  );
}
function SlideSurfaceEditor({
  references: resolver,
  liveReferences,
  onCitationProposal,
  sharedReferences,
  content,
  execute,
  select,
  dataSnapshots = [],
  readOnly = false,
  sharedEditing,
  documentConversion,
  layout,
  focusAddress,
  animationSources,
  openAnimation,
  citations,
}: Omit<SlideSurfaceProps, 'locale' | 'labels'>) {
  const guardExport = useContext(EditorExportGuardContext);
  const latestExportGuard = useLatest(guardExport);
  const references = useMemo(
    () => (sharedReferences ? resolver?.forRetainedVersions() : resolver),
    [resolver, sharedReferences],
  );
  const inputs = useContext(EditorInputsContext);
  const inputGuard = useSlideInputGuard(inputs);
  const overlays = useSlideOverlays();
  const [documentOpening, setDocumentOpening] = useState<{
    opener?: HTMLButtonElement | null;
    fallback?: HTMLButtonElement | null;
  }>();
  const [activeId, setActiveId] = useState(content.slides[0]?.id ?? ''),
    [selected, setSelected] = useState<string[]>([]),
    [pages, setPages] = useState<string[]>([]),
    [view, setView] = useState<CanvasView>(initialCanvasView),
    [error, setError] = useState(''),
    tools = useSlideTools(),
    navigator = useNavigatorState();
  useFocusAddress(focusAddress, content.slides, setActiveId, setSelected);
  const clipboard = useRef<SlideObject[]>([]);
  const slide = content.slides.find((s) => s.id === activeId) ?? content.slides[0],
    index = content.slides.indexOf(slide),
    objects = slide?.objects ?? [],
    ids = selected.filter((id) => objects.some((o) => o.id === id)),
    chosen = objects.filter((o) => ids.includes(o.id));
  const referenceProjections = useProjectedObjects(content, references);
  const citationDrawings = useSlideCitationDrawings(content, citations);
  const projectedByPage = useMemo(() => {
    if (!citationDrawings.size && !slideCitationObjects(content).length)
      return referenceProjections;
    return new Map(
      content.slides.map((page) => {
        const map = new Map(referenceProjections.get(page.id));
        for (const o of page.objects)
          if (o.citation)
            map.set(o.id, {
              ...drawnCitationObject(o, citationDrawings.get(o.id)),
              citation: o.citation,
            });
        return [page.id, map];
      }),
    );
  }, [content, referenceProjections, citationDrawings]);
  const exportState = useLatest({ content, slide, pages, references, liveReferences, citations });
  const apply = checkedApply(content, readOnly, execute, setError);
  const choose = (next: string[], pageId = slide?.id) => {
    setSelected(next);
    select(next, undefined, pageId);
  };
  const editing: SlideEditing = {
    content,
    slide,
    ids,
    readOnly,
    sharedEditing,
    references,
    liveReferences,
    citations,
    citationDrawings,
    apply,
    choose,
    setError,
  };
  const citationItems = useMemo(
    () =>
      content.slides.flatMap((page, index) =>
        page.objects.flatMap((object) =>
          object.liveQuote
            ? [
                {
                  id: JSON.stringify([page.id, object.id]),
                  pageId: page.id,
                  objectId: object.id,
                  location: page.title || `スライド ${index + 1}`,
                  reference: slideLiveReference(content, object.liveQuote),
                },
              ]
            : [],
        ),
      ),
    [content],
  );
  const [newer, setNewer] = useState<ReadonlySet<string>>(() => new Set());
  const citationContext = useLatest({ slide, chosen, apply, choose, onCitationProposal });
  const citationTools = (
    <LiveReferenceTools
      connection={liveReferences}
      items={citationItems}
      selected={
        chosen.length === 1
          ? citationItems.find(
              ({ pageId, objectId }) => pageId === slide?.id && objectId === chosen[0].id,
            )
          : undefined
      }
      readOnly={readOnly}
      removeLabel={sharedReferences ? '引用オブジェクトを削除' : undefined}
      onNewer={setNewer}
      canPropose={!!onCitationProposal}
      captureInsert={() => {
        if (!slide) throw new Error('挿入するスライドを選んでください。');
        const pageId = slide.id;
        const anchor = chosen.length === 1 ? chosen[0] : undefined;
        return (reference, propose) => {
          const current = citationContext.current;
          if (
            current.slide?.id !== pageId ||
            (anchor &&
              (current.chosen.length !== 1 ||
                current.chosen[0].id !== anchor.id ||
                canonicalJson(current.chosen[0].bounds) !== canonicalJson(anchor.bounds)))
          )
            throw new Error('挿入位置が変わりました。もう一度選んでください。');
          const id = newId('object');
          // A shared deck keeps whole citations inline: its codec carries no table (finding 79).
          const cmd = insertSlideCitation(pageId, id, reference, anchor?.bounds, {
            inline: !!sharedReferences,
          });
          if (propose) {
            if (!current.onCitationProposal) throw new Error('引用を提案できません。');
            current.onCitationProposal(cmd, cmd.label);
            return;
          }
          if (!current.apply(cmd))
            throw new Error('引用を確定できませんでした。状態を確認してください。');
          current.choose([id], pageId);
        };
      }}
      change={(expected, replacement, propose) => {
        const item = citationItems.find(({ id }) => id === expected.id);
        if (!item) throw new Error('対象引用が変わりました。もう一度確認してください。');
        const cmd = changeSlideCitation(
          item.pageId,
          item.objectId,
          expected.reference,
          replacement,
          { inline: !!sharedReferences },
        );
        const current = citationContext.current;
        if (propose) {
          if (!current.onCitationProposal) throw new Error('引用を提案できません。');
          current.onCitationProposal(cmd, cmd.label);
        } else if (!current.apply(cmd))
          throw new Error('引用を確定できませんでした。状態を確認してください。');
      }}
    />
  );
  const stableLayerActions = useStableLayerActions({
    choose,
    patch: (id, patch) => slide && apply(patchObjects(slide.id, [id], patch)),
  });
  const { flushSlideInputs, navigate, addSlide } = pageActions(
    editing,
    inputs,
    () => exportState.current.content,
    setActiveId,
  );
  const { add, image, action, geometry } = objectActions(editing, chosen, clipboard);
  const { output, exportOutput, chooseAnimation } = surfaceCommands(editing, {
    guardExport: () => latestExportGuard.current?.(),
    inputs,
    exportState,
    animationSources,
    setAnimationChoice: overlays.setAnimationChoice,
  });
  const toolbar = (
    <SlideToolbar
      editing={editing}
      onChooseAnimation={animationSources && (() => chooseAnimation())}
      dataSnapshots={dataSnapshots}
      {...tools}
      onAdd={add}
      onImage={(f) => void image(f)}
      onAction={action}
      onAddSlide={addSlide}
      fromDocumentDisabledReason={
        documentConversion && !documentConversion.canCreate && !documentConversion.canAppend
          ? (documentConversion.appendReason ?? 'この作業場所では文書からデッキを作成できません。')
          : undefined
      }
      onFromDocument={
        documentConversion &&
        ((trigger) => {
          if (inputGuard.isComposing() || !flushSlideInputs()) return;
          const opener = trigger
            .closest('.ep-menu')
            ?.querySelector<HTMLButtonElement>('button[aria-expanded]');
          const fallback = trigger
            .closest('.ep-overflow-tools')
            ?.querySelector<HTMLButtonElement>('button[aria-expanded]');
          setDocumentOpening({ opener, fallback });
        })
      }
      onPresent={(trigger) => {
        if (inputGuard.isComposing() || !flushSlideInputs()) return;
        overlays.setPresentation({
          pageId: slide?.id,
          trigger,
          menuTrigger: trigger
            .closest('.ep-overflow-tools')
            ?.querySelector<HTMLButtonElement>('button[aria-expanded]'),
        });
      }}
      onExport={(format, scope, scale, trigger) => {
        if (inputGuard.isComposing()) return;
        if (format === 'svg' || format === 'png') {
          void output(format, scope, scale);
          return;
        }
        if (!flushSlideInputs()) return;
        const opener = trigger
          .closest('.ep-menu')
          ?.querySelector<HTMLButtonElement>('button[aria-expanded]');
        const fallback = trigger
          .closest('.ep-overflow-tools')
          ?.querySelector<HTMLButtonElement>('button[aria-expanded]');
        overlays.setExportOpening({ format, scale, opener, fallback });
      }}
      onPptx={() => overlays.setPptxOpen(true)}
    />
  );
  const left = (
    <SlideNavigator
      editing={editing}
      objects={objects}
      pages={pages}
      setPages={setPages}
      setActiveId={setActiveId}
      navigate={navigate}
      flushInputs={flushSlideInputs}
      onAddSlide={addSlide}
      {...navigator}
      layerActions={stableLayerActions}
    />
  );
  const inspector = (
    <SlideInspector
      editing={editing}
      chosen={chosen}
      onGeometry={geometry}
      onChooseAnimation={animationSources && chooseAnimation}
      onPreviewAnimation={overlays.setAnimationPreview}
      openAnimation={openAnimation}
    />
  );
  return (
    <>
      <div className="slide-surface" {...inputGuard.events}>
        <EditorLayout
          viewKey="slide"
          leftLabel="Slide navigator"
          inspectorLabel="Slide inspector"
          toolbar={toolbar}
          left={left}
          inspector={inspector}
          status={
            <SlideStatus
              index={index}
              count={content.slides.length}
              selected={ids.length}
              view={view}
              setView={setView}
              navigate={navigate}
            />
          }
          {...layout}
        >
          {citationTools}
          {citations?.inserter && !readOnly && (
            <SlideCitationInsertTools
              connection={citations as Parameters<typeof SlideCitationInsertTools>[0]['connection']}
              slideId={slide?.id}
              content={() => exportState.current.content}
              apply={apply}
              onPlaced={(objectId, pageId) => choose([objectId], pageId)}
            />
          )}
          {sharedReferences &&
            chosen.length === 1 &&
            (chosen[0].liveQuote || chosen[0].reference) && (
              <SharedReferenceActions
                key={canonicalJson([
                  slide?.id,
                  chosen[0].id,
                  chosen[0].liveQuote ?? chosen[0].reference,
                ])}
                editing={editing}
                object={chosen[0]}
              />
            )}
          <SlideStage
            liveReferences={liveReferences}
            newer={liveReferences ? newer : undefined}
            editing={editing}
            error={error}
            view={view}
            setView={setView}
            projected={slide && projectedByPage.get(slide.id)}
            onAction={action}
            onImage={(f, p) => void image(f, { ...p, width: 320, height: 220 })}
            onPage={(delta) => navigate(index + delta)}
            tools={tools}
            onAdd={add}
          />
        </EditorLayout>
        <SlideOverlays
          editing={editing}
          animationSources={animationSources}
          overlays={overlays}
          isComposing={inputGuard.isComposing}
        />
        {documentOpening && documentConversion && (
          <SlideDocumentDialog
            opening={documentOpening}
            host={documentConversion}
            isComposing={inputGuard.isComposing}
            close={() => setDocumentOpening(undefined)}
          />
        )}
        {overlays.exportOpening && (
          <SlideExportDialog
            editing={editing}
            opening={overlays.exportOpening}
            start={exportOutput}
            isComposing={inputGuard.isComposing}
            close={() => overlays.setExportOpening(undefined)}
          />
        )}
      </div>
      {overlays.pptxOpen && (
        <PptxExport
          editing={editing}
          pages={pages}
          setActiveId={setActiveId}
          isComposing={inputGuard.isComposing}
          close={() => overlays.setPptxOpen(false)}
        />
      )}
    </>
  );
}
/** Reference warnings, the surface error and the current slide's canvas. */
function SlideStage({
  error,
  tools,
  onAdd,
  ...props
}: Omit<Parameters<typeof SlideCanvas>[0], 'slide' | 'inserting' | 'onInsert'> & {
  error: string;
  tools: ReturnType<typeof useSlideTools>;
  onAdd: ReturnType<typeof objectActions>['add'];
}) {
  const t = useWording();
  const { editing } = props;
  const onInsert = (bounds: Bounds) => {
    onAdd('shape', { shape: tools.inserting, bounds });
    if (!tools.repeat) tools.setInserting(undefined);
  };
  return (
    <>
      <ReferenceWarnings items={editing.slide?.objects ?? []} resolver={editing.references} />
      {error && (
        <div role="alert" className="surface-error">
          {t(error)}
          <button onClick={() => editing.setError('')}>{t('Dismiss')}</button>
        </div>
      )}
      {editing.slide ? (
        <SlideCanvas
          {...props}
          slide={editing.slide}
          inserting={tools.inserting}
          onInsert={onInsert}
        />
      ) : (
        <div className="empty">
          <FileText size={40} />
          <p>{t('Add a blank slide or choose a layout to start.')}</p>
        </div>
      )}
    </>
  );
}
/** Animation and presentation dialogs over the editor. */
function SlideOverlays({
  overlays: props,
  editing,
  animationSources,
  isComposing,
}: {
  overlays: SlideOverlayState;
  editing: SlideEditing;
  animationSources: SlideAnimationProps['animationSources'];
  isComposing(): boolean;
}) {
  const { animationChoice, animationPreview } = props;
  return (
    <>
      {animationChoice && animationSources && (
        <AnimationChoice
          editing={editing}
          sources={animationSources}
          choice={animationChoice}
          close={() => props.setAnimationChoice(undefined)}
        />
      )}
      {animationPreview && (
        <AnimationPreviewDialog
          animation={animationPreview}
          close={() => props.setAnimationPreview(undefined)}
        />
      )}
      {props.presentation && (
        <SlidePresentation
          editing={editing}
          {...props.presentation}
          isComposing={isComposing}
          close={() => props.setPresentation(undefined)}
        />
      )}
    </>
  );
}
function SlideCanvas({
  editing,
  slide,
  view,
  setView,
  projected,
  liveReferences,
  newer,
  onAction,
  onImage,
  onPage,
  inserting,
  onInsert,
}: {
  editing: SlideEditing;
  slide: Slide;
  view: CanvasView;
  setView(view: CanvasView): void;
  projected: Map<string, SlideObject> | undefined;
  liveReferences?: LiveReferenceConnection;
  newer?: ReadonlySet<string>;
  onAction(action: string, value?: number): void;
  onImage(file: File, point: { x: number; y: number }): void;
  onPage(delta: number): void;
  inserting: ShapeKind | undefined;
  onInsert(bounds: Bounds): void;
}) {
  const { content, apply } = editing;
  const objectIndex = useMemo(
    () => new Map(slide.objects.map((object, index) => [object.id, { object, index }])),
    [slide.objects],
  );
  const targets = slidePaintOrder(slide).map((o) => {
    // A citation object draws its resolved image or value (or the placeholder).
    if (o.citation) return canvasTarget(projected?.get(o.id) ?? o, objectIndex.get(o.id)!.index);
    const src = (projected?.get(o.id) ?? o).src;
    return canvasTarget(src === o.src ? o : { ...o, src }, objectIndex.get(o.id)!.index);
  });
  const render = useCallback(
    (target: CanvasTarget) => {
      const object = target as SlideCanvasTarget;
      return object.liveQuote ? (
        <SlideLiveDrawing
          object={{ ...object, liveQuote: slideLiveReference(content, object.liveQuote) }}
          connection={liveReferences}
          newer={newer?.has(JSON.stringify([slide.id, object.id]))}
        />
      ) : (
        renderCanvasTarget(target)
      );
    },
    [content, liveReferences, newer, slide.id],
  );
  return (
    <CanvasStage
      label="Slide canvas"
      width={content.width}
      height={content.height}
      background={slide.background}
      hideControls
      view={view}
      onViewChange={setView}
      selected={editing.ids}
      targets={targets}
      onSelect={editing.choose}
      onTransform={(ids, delta) => apply(transformObjects(slide.id, ids, delta))}
      onDelete={() => onAction('delete')}
      onAction={onAction}
      onEditText={(id, text, runs) => apply(updateObject(slide.id, id, { text, runs }))}
      onImage={onImage}
      onPage={onPage}
      readOnly={editing.readOnly}
      insertion={!!inserting}
      onInsert={onInsert}
      render={render}
    />
  );
}
function AnimationChoice({
  editing,
  sources,
  choice,
  close,
}: {
  editing: SlideEditing;
  sources: NonNullable<SlideAnimationProps['animationSources']>;
  choice: AnimationChoiceState;
  close(): void;
}) {
  return (
    <AnimationChoiceDialog
      sources={sources}
      current={choice.current}
      close={close}
      apply={(animation) => {
        const id = choice.objectId ?? newId('animation');
        const cmd = choice.current
          ? replaceSlideAnimation(choice.pageId, id, choice.current, animation)
          : placeSlideAnimation(choice.pageId, animation, id);
        if (!editing.apply(cmd)) return false;
        editing.choose([id], choice.pageId);
        return true;
      }}
    />
  );
}
function PptxExport({
  editing,
  pages,
  setActiveId,
  isComposing,
  close,
}: {
  editing: SlideEditing;
  pages: string[];
  setActiveId(id: string): void;
  isComposing(): boolean;
  close(): void;
}) {
  const t = useWording();
  const { content: native, liveReferences, citations } = editing;
  // Citations are resolved for export as one capture before the dialog gets the deck; a deck
  // with a citation that is not usable is not exported.
  const [cited, setCited] = useState<{ content?: SlideContent; error?: string }>(() =>
    slideCitationObjects(native).length ? {} : { content: native },
  );
  // A Host change notice drops the drawn deck; it is resolved again before any export.
  const [revision, setRevision] = useState(0);
  const drawnFor = useRef<{ native: string; content: SlideContent } | undefined>(undefined);
  useEffect(
    () =>
      citations?.resolver.subscribe(() => {
        drawnFor.current = undefined;
        setRevision((n) => n + 1);
      }),
    [citations],
  );
  useEffect(() => {
    drawnFor.current = undefined;
    if (!slideCitationObjects(native).length) return setCited({ content: native });
    if (!citations) return setCited({ error: '引用を含む出力には引用の接続が必要です。' });
    setCited({});
    const controller = new AbortController();
    captureSlideCitations(native, citations, 'export', controller.signal).then(
      (drawings) => {
        if (controller.signal.aborted) return;
        const content = {
          ...native,
          slides: native.slides.map((page) => ({
            ...page,
            objects: page.objects.map((o) => drawnCitationObject(o, drawings.get(o))),
          })),
        };
        drawnFor.current = { native: canonicalJson(native), content };
        setCited({ content });
      },
      (error: unknown) =>
        !controller.signal.aborted &&
        setCited({ error: error instanceof Error ? error.message : String(error) }),
    );
    return () => controller.abort();
  }, [native, citations, revision]);
  /** The Host's capture must be the deck the citations were resolved for. */
  const drawCitations = (captured: SlideContent) => {
    if (!slideCitationObjects(captured).length) return captured;
    const drawn = drawnFor.current;
    if (!drawn || drawn.native !== canonicalJson(captured))
      throw Error('引用の解決後にデッキが変わりました。書き出しを開き直してください。');
    return drawn.content;
  };
  if (cited.error)
    return (
      <p role="alert">
        {cited.error} <button onClick={close}>{t('Dismiss')}</button>
      </p>
    );
  const content = cited.content;
  if (!content) return <p role="status">{t('Opening PPTX export…')}</p>;
  return (
    <Suspense fallback={<p role="status">{t('Opening PPTX export…')}</p>}>
      <SlidePptxDialog
        content={content}
        selectedPageIds={pages}
        isComposing={isComposing}
        drawCitations={drawCitations}
        resolveReference={
          liveReferences &&
          ((reference) =>
            projectLiveFigure(
              reference,
              liveReferences.provider,
              liveReferences.destinationArtifactId,
            ))
        }
        onClose={close}
        onNavigate={(address) => {
          if (!content.slides.some((s) => s.id === address.slideId)) return;
          setActiveId(address.slideId!);
          editing.choose(address.elementId ? [address.elementId] : [], address.slideId);
        }}
      />
    </Suspense>
  );
}
