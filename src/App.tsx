import { Header } from './components/Header';
import { LeftPanel } from './components/LeftPanel';
import { SpectrogramCanvas } from './components/SpectrogramCanvas';
import { Footer } from './components/Footer';

export default function App() {
  return (
    <div className="bg-surface-bright text-stone-800 h-screen w-screen overflow-hidden flex flex-col font-manrope select-none">
      <Header />
      <div className="flex-1 flex overflow-hidden relative">
        <LeftPanel />
        <SpectrogramCanvas />
      </div>
      <Footer />
    </div>
  );
}
