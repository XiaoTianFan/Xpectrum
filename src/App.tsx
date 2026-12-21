import { lazy, Suspense, useEffect, useRef, useState } from 'react';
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
import { openMedia } from './lib/console/files';
import { OutputStatus } from './components/console/OutputTabs';
import { StudioDialogs } from './components/console/StudioDialogs';
import { ConsoleTransport } from './components/console/ConsoleTransport';

const Console = lazy(() => import('./components/console/Console'));

const Metering = lazy(() => import('./components/metering/Metering'));

const VideoPreview = lazy(() => import('./components/VideoPreview'));

export default function App() {
  const [toolsOpen, setToolsOpen] = useState(false);
  const view = useStudio((s) => s.view);
  const consoleMode = useStudio(onConsole);
  const editor = view === 'spectrogram';
  const [visitedMeters, setVisitedMeters] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const metering = view === 'metering';
  const video = useAppStore((state) => state.video);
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
        {visitedMeters && (
          <Suspense
            fallback={
              <div className="m-auto" role="status">
                Loading meters…
              </div>
            }
          >
            <Metering active={metering} />
          </Suspense>
        )}
        {video && !consoleMode && (
          <Suspense fallback={null}>
            <VideoPreview source={video} metering={metering} />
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
