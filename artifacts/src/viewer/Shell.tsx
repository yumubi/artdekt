import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { lazy, type ReactNode, Suspense, useEffect } from 'react';
import { useLocation } from 'wouter';

import { useBrowserSession } from './hooks/useBrowserSession';
import { t } from './i18n';
import { startEmbedChild } from './lib/embed-bridge';
import { canonicalPath, parseRoute } from './lib/route';
import { CodexTasks } from './tasks/CodexTasks';

const ArtboardLayout = lazy(() =>
  import('./layouts/ArtboardLayout').then(({ ArtboardLayout }) => ({ default: ArtboardLayout })),
);
const ArtifactList = lazy(() =>
  import('./layouts/ArtifactList').then(({ ArtifactList }) => ({ default: ArtifactList })),
);
const DevPreviewLayout = lazy(() =>
  import('./devpreview/DevPreviewLayout').then(({ DevPreviewLayout }) => ({
    default: DevPreviewLayout,
  })),
);
const SettingsLayout = lazy(() =>
  import('./layouts/SettingsLayout').then(({ SettingsLayout }) => ({ default: SettingsLayout })),
);
const DeviceLayout = lazy(() =>
  import('./layouts/DeviceLayout').then(({ DeviceLayout }) => ({ default: DeviceLayout })),
);
const DocumentLayout = lazy(() =>
  import('./layouts/DocumentLayout').then(({ DocumentLayout }) => ({ default: DocumentLayout })),
);
const HtmlLayout = lazy(() =>
  import('./layouts/HtmlLayout').then(({ HtmlLayout }) => ({ default: HtmlLayout })),
);
const StoryboardLayout = lazy(() =>
  import('./storyboard').then(({ StoryboardLayout }) => ({ default: StoryboardLayout })),
);
const SlidesLayout = lazy(() =>
  import('./slides/SlidesLayout').then(({ SlidesLayout }) => ({ default: SlidesLayout })),
);
const WhiteboardLayout = lazy(() =>
  import('./whiteboard/WhiteboardLayout').then(({ WhiteboardLayout }) => ({
    default: WhiteboardLayout,
  })),
);
const PreviewLayout = lazy(() =>
  import('./layouts/PreviewLayout').then(({ PreviewLayout }) => ({ default: PreviewLayout })),
);

const styles = stylex.create({
  unknown: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
    padding: 24,
    color: cssVar.colorTextSecondary,
    fontFamily: cssVar.fontFamily,
    fontSize: 14,
  },
});

const local = (page: ReactNode) => <>{page}</>;

function Embedded({ id, type }: { id: string; type: 'artboard' | 'document' }) {
  useEffect(() => startEmbedChild()?.close, []);
  return type === 'document' ? <DocumentLayout id={id} /> : <ArtboardLayout id={id} />;
}

function RouteView() {
  const [path] = useLocation();
  const route = parseRoute(path);
  useEffect(() => {
    if (!document.documentElement.dataset.artdektArtifactId) return;
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) return;
    const url = new URL(location.href);
    url.pathname = canonicalPath(url.pathname, new URL(canonical.href).pathname);
    if (url.href !== location.href) history.replaceState(history.state, '', url);
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [path]);
  if (route.kind === 'list') return local(<ArtifactList />);
  if (route.kind === 'members' || route.kind === 'storage')
    return <SettingsLayout page={route.kind} />;
  if (route.kind === 'devices') return <DeviceLayout connect={route.connect} />;
  if (route.kind === 'unknown')
    return <div {...stylex.props(styles.unknown)}>No artifact lives at this address.</div>;
  if (route.kind === 'devPreview') return <DevPreviewLayout id={route.id} />;
  const id = document.documentElement.dataset.artdektArtifactId ?? route.id;
  const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  const address = canonical && parseRoute(new URL(canonical.href).pathname);
  const nativeId =
    address && address.kind === route.kind && address.type === route.type ? address.id : route.id;
  if ((route.kind === 'artifact' || route.kind === 'preview') && route.type === 'storyboard')
    return <StoryboardLayout id={nativeId} key={nativeId} readOnly={route.kind === 'preview'} />;
  if (route.kind === 'preview') return <PreviewLayout id={id} type={route.type} />;
  if (route.kind === 'embed') return <Embedded id={id} type={route.type} />;
  if (route.type === 'slides')
    return local(<SlidesLayout id={nativeId} key={nativeId} sourceId={id} />);
  if (route.type === 'html') return local(<HtmlLayout id={id} />);
  if (route.type === 'document') return local(<DocumentLayout id={id} />);
  if (route.type === 'whiteboard') return local(<WhiteboardLayout id={nativeId} />);
  return local(<ArtboardLayout id={id} />);
}

function ArtifactTasks() {
  const [path] = useLocation();
  if (parseRoute(path).kind !== 'artifact') return null;
  return <CodexTasks artifact={path} key={path} />;
}

export function Shell() {
  useBrowserSession();
  return (
    <Suspense
      fallback={
        <div {...stylex.props(styles.unknown)} role="status">
          {t('common.loading')}
        </div>
      }
    >
      <RouteView />
      <ArtifactTasks />
    </Suspense>
  );
}
