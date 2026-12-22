import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from 'react';
import { Header } from './components/Header';
import { LeftPanel } from './components/LeftPanel';
import { MobileToolbar } from './components/MobileToolbar';
import { SpectrogramCanvas } from './components/SpectrogramCanvas';
import { Footer } from './components/Footer';
import { toggleAudioPlayback } from './lib/useAudioPlayback';
import { useAppStore } from './store';
import { X } from 'lucide-react';
import { useStudio, onConsole, navigate, showChooser, type View } from './lib/console/actions';
import { toggleConsole } from './lib/console/transport';
import { useConsole } from './lib/console/session';
import { openMedia } from './lib/console/files';
import { OutputStatus } from './components/console/OutputTabs';
import { StudioDialogs } from './components/console/StudioDialogs';
import { ConsoleTransport } from './components/console/ConsoleTransport';

const loadConsole = () => import('./components/console/Console');
const loadMeters = () => import('./components/metering/Metering');
const deferred = { Console: lazy(loadConsole), Metering: lazy(loadMeters) };
type Panels = { Console: ComponentType; Metering: ComponentType<{ active: boolean }> };

const VideoPreview = lazy(() => import('./components/VideoPreview'));

export default function App() {
  // Resolve the panels after first paint. A cold Suspense fallback can
  // otherwise hold back the mixer and its meter tap for ~300 ms after
  // the last analysis job completes. Loading code never opens a device.
  const [{ Console, Metering }, setPanels] = useState<Panels>(deferred);
  useEffect(() => {
    const start = () => {
      void Promise.all([loadConsole(), loadMeters()])
        .then(([desk, meters]) => setPanels({ Console: desk.default, Metering: meters.default }))
        .catch(() => {}); // Lazy imports retry on demand.
    };
    if (window.requestIdleCallback) {
      const id = window.requestIdleCallback(start, { timeout: 1000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(start, 50);
    return () => window.clearTimeout(id);
  }, []);
  const [toolsOpen, setToolsOpen] = useState(false);
  const view = useStudio((s) => s.view);
  const consoleMode = useStudio(onConsole);
  const editor = view === 'spectrogram';
  const [visitedMeters, setVisitedMeters] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const metering = view === 'metering';
  const video = useAppStore((state) => state.video);
  const videoLanes = useConsole((s) => !!s.project.videos?.length);
  const docked = useAppStore((s) => s.processorPanel !== null || s.findingSimilar) && toolsOpen && editor;
  const analysis = useAppStore((s) => s.activeTab === 'analysis' && s.currentHistoryIndex >= 0) && toolsOpen && editor;
  const warning = useAppStore((state) => state.processingWarning);
  const clearWarning = useAppStore((state) => state.setProcessingWarning);
  function switchView(next: View) {
    if (next === 'metering') {
      setVisitedMeters(true);
      useAppStore.getState().setMonitor(null);
    }
    navigate(next);
    setToolsOpen(false);
  }

  useEffect(() => {
    setToolsOpen(false);
  }, [view]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (
        e.target instanceof Element &&
        e.target.closest('button, input:not([aria-label=Volume]), textarea, select, [contenteditable]')
      )
        return;
      e.preventDefault();
      if (onConsole(useStudio.getState())) toggleConsole();
      else toggleAudioPlayback();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  return (
    <div
      className="workspace bg-surface-main text-stone-800 h-full flex flex-col font-manrope select-none"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        if (document.querySelector('dialog[open]')) return;
        setToolsOpen(false);
        void openMedia(Array.from(e.dataTransfer.files));
      }}
    >
      <Header view={view} switchView={switchView} fileInputRef={fileInput} onOpen={() => setToolsOpen(false)} />
      {editor && <OutputStatus />}
      {editor && <MobileToolbar open={toolsOpen} setOpen={setToolsOpen} />}
      <div
        className={
          'flex-1 flex min-h-0 overflow-hidden relative' +
          (docked ? ' processor-dock' : analysis ? ' analysis-dock' : '')
        }
      >
        {view === 'console' && (
          <Suspense
            fallback={
              <div className="m-auto" role="status">
                Loading Console…
              </div>
            }
          >
            <Console />
          </Suspense>
        )}
        {editor && (
          <>
            {toolsOpen && !docked && (
              <button
                aria-label="Close tools"
                onClick={() => setToolsOpen(false)}
                className="drawer-scrim absolute inset-0 z-40 bg-black/25 lg:hidden"
              />
            )}
            <LeftPanel open={toolsOpen} onClose={() => setToolsOpen(false)} />
            <SpectrogramCanvas chooseFile={showChooser} openMeters={() => switchView('metering')} />
          </>
        )}
        {(visitedMeters || consoleMode) && (
          <Suspense
            fallback={metering ? <div className="m-auto" role="status">Loading meters…</div> : null}
          >
            <Metering active={metering} />
          </Suspense>
        )}
        {(consoleMode ? videoLanes : video) && (
          <Suspense fallback={null}>
            <VideoPreview source={video} metering={metering} consoleMode={consoleMode} />
          </Suspense>
        )}
      </div>
      {warning && (
        <div
          role="alert"
          className="shrink-0 flex items-center justify-between gap-3 bg-amber-50 px-3 text-sm text-amber-900"
        >
          {warning}
          <button aria-label="Dismiss warning" className="p-3" onClick={() => clearWarning(null)}>
            <X size={18} />
          </button>
        </div>
      )}
      {consoleMode ? <ConsoleTransport /> : <Footer metering={metering} />}
      <StudioDialogs fileInput={fileInput} />
    </div>
  );
}
