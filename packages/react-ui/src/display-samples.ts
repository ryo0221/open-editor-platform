import {
  sealReactComponent,
  sealReactEnvironment,
  type ReactUiDocument,
  type RegisteredReactComponent,
} from '@editor-platform/react-ui-core';

/**
 * How the display unit check (docs/deliverable-display-design.md) makes valid members of a React
 * UI document: component registrations and the environment are sealed by the hash of their
 * content, so a new or changed one is sealed again, as a registry publishes it.
 */
type Dependency = ReactUiDocument['environment']['dependencies'][number];

/** A component registration sealed again after `edit`. */
function resealed(
  component: RegisteredReactComponent,
  edit: (ref: RegisteredReactComponent['ref']) => Partial<RegisteredReactComponent['ref']>,
): RegisteredReactComponent {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { contractHash, ...ref } = component.ref;
  return structuredClone(
    sealReactComponent({ ...structuredClone(component), ref: { ...ref, ...edit(component.ref) } }),
  );
}
/** Another component of the same registry: a new component ID. */
export const newComponent = (component: unknown, id: string) =>
  resealed(component as RegisteredReactComponent, () => ({ componentId: id }));
/** The component's next patch version, sealed. */
export const nextComponentVersion = (component: unknown) =>
  resealed(component as RegisteredReactComponent, (ref) => ({
    version: ref.version.replace(/\d+$/, (n) => String(Number(n) + 1)),
  }));

/** Seal the document's environment again with `dependencies` (and a provider's order). */
function resealEnvironment(doc: ReactUiDocument, dependencies: Dependency[], order: string[]) {
  const env = doc.environment;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { hash, ...ref } = env.ref;
  const sealed = sealReactEnvironment({
    ...structuredClone(env),
    dependencies: structuredClone(dependencies),
    providerOrder: [...order],
    ref,
  });
  // The check puts the member into this same environment: only its order and hash change here.
  env.providerOrder.splice(0, env.providerOrder.length, ...order);
  env.ref.hash = sealed.ref.hash;
}
/** A new dependency, placed last (a provider innermost), with the environment sealed again. */
export function newDependency(dependency: unknown, id: string, content: unknown): unknown {
  const doc = content as ReactUiDocument;
  const d = dependency as Dependency;
  const order =
    d.kind === 'provider' ? [...doc.environment.providerOrder, id] : doc.environment.providerOrder;
  resealEnvironment(doc, [...doc.environment.dependencies, d], order);
  return d;
}
/** A provider's props or a package's version changed, with the environment sealed again. */
export function changedDependency(dependency: unknown, content: unknown): unknown {
  const doc = content as ReactUiDocument;
  const d = structuredClone(dependency as Dependency);
  if (d.kind === 'provider') d.props = { ...d.props, displayCheck: true };
  else if (d.kind === 'package')
    d.version = d.version.replace(/\d+$/, (n) => String(Number(n) + 1));
  else return dependency;
  resealEnvironment(
    doc,
    doc.environment.dependencies.map((x) => (x.id === d.id ? d : x)),
    doc.environment.providerOrder,
  );
  return d;
}
/** A breakpoint wider than the widest one (minimum widths strictly increase). */
export function widerBreakpoint(breakpoint: unknown, _id: string, content: unknown): unknown {
  const widest = Math.max(0, ...(content as ReactUiDocument).breakpoints.map((b) => b.minWidth));
  return { ...(breakpoint as object), minWidth: widest + 200 };
}
