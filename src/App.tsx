import { useState } from 'react';
import { Header } from './components/Header';
import { LeftPanel } from './components/LeftPanel';
import { MobileToolbar } from './components/MobileToolbar';
import { SpectrogramCanvas } from './components/SpectrogramCanvas';
import { Footer } from './components/Footer';
import { useAppStore } from './store';
import { X } from 'lucide-react';

export default function App() {
  const [toolsOpen, setToolsOpen] = useState(false);
  const warning = useAppStore(state => state.processingWarning);
  const clearWarning = useAppStore(state => state.setProcessingWarning);

  return (
    <div className="workspace bg-surface-main text-stone-800 h-full flex flex-col font-manrope select-none">
      <Header onUpload={() => setToolsOpen(false)} />
      <MobileToolbar open={toolsOpen} setOpen={setToolsOpen} />
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {toolsOpen && (
          <button aria-label="Close tools" onClick={() => setToolsOpen(false)}
            className="absolute inset-0 z-40 bg-black/25 lg:hidden" />
        )}
        <LeftPanel open={toolsOpen} onClose={() => setToolsOpen(false)} />
        <SpectrogramCanvas />
        {warning && (
          <div role="alert" className="absolute inset-x-0 bottom-0 z-50 flex items-center justify-between gap-3 bg-amber-50 px-3 text-sm text-amber-900">
            {warning}
            <button aria-label="Dismiss warning" className="p-3" onClick={() => clearWarning(null)}><X size={18} /></button>
          </div>
        )}
      </div>
      <Footer />
    </div>
  );
}
