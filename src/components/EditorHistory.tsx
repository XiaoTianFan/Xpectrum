import { useEffect } from 'react';
import { Undo2, Redo2 } from 'lucide-react';
import { canRedo, canUndo } from '../lib/editorHistory';
import { useAppStore } from '../store';
import { travelPlacement, usePlacement } from '../lib/placement';

function undo() {
  if (!travelPlacement(-1)) useAppStore.getState().undo();
}
function redo() {
  if (!travelPlacement(1)) useAppStore.getState().redo();
}

export function HistoryButtons() {
  const placing = usePlacement((s) => !!s.draft);
  const forward = usePlacement((s) => s.future.length > 0);
  const undoable = useAppStore((s) => (placing ? !s.isProcessing : canUndo(s)));
  const redoable = useAppStore((s) => (placing ? !s.isProcessing && forward : canRedo(s)));
  return (
    <div className="editor-history">
      <button type="button" aria-label="Undo" title="Undo (Ctrl/⌘ Z)" disabled={!undoable} onClick={undo}>
        <Undo2 size={18} />
      </button>
      <button type="button" aria-label="Redo" title="Redo (Ctrl/⌘ Shift Z)" disabled={!redoable} onClick={redo}>
        <Redo2 size={18} />
      </button>
    </div>
  );
}

const controls = '#tools-panel .edit-tools, #tools-panel input[type=range], dialog.eq-dialog';
const sliders = 'input[type=range], [role=slider]';
const numeric = 'input[type=number]';

// Keep live updates during a drag. Start in capture before the first change,
// finish after React handles release, including drags ending outside the panel.
export function useEditorHistory() {
  useEffect(() => {
    const { beginEdit, endEdit } = useAppStore.getState();
    let pointer: number | null = null;
    let field: HTMLInputElement | null = null;
    let held: string | null = null;
    function finish() {
      held = null;
      field = null;
      pointer = null;
      endEdit();
    }
    function start(e: PointerEvent) {
      if (!e.isPrimary || e.button !== 0 || !(e.target instanceof Element)) return;
      if (field && e.target !== field) field.blur();
      if (pointer !== null || held) finish();
      if (
        !e.target.closest('.level-guides') &&
        !(e.target.closest(controls) && (e.target.closest(sliders) || e.target.closest('svg:not(button svg), canvas')))
      )
        return;
      pointer = e.pointerId;
      beginEdit();
    }
    function release(e: PointerEvent) {
      if (pointer === e.pointerId) finish();
    }
    function focus(e: FocusEvent) {
      if (e.target instanceof HTMLInputElement && e.target.matches(numeric) && e.target.closest(controls)) {
        field = e.target;
        beginEdit();
      }
    }
    function blur(e: FocusEvent) {
      if (e.target === field) finish();
    }
    function keyStart(e: KeyboardEvent) {
      if (e.repeat || e.metaKey || e.ctrlKey || !(e.target instanceof Element) || !e.target.closest(controls)) return;
      if (!e.target.closest(sliders) || !/^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/.test(e.key)) return;
      held = e.key;
      beginEdit();
    }
    function keyEnd(e: KeyboardEvent) {
      if (held === e.key) finish();
    }
    function shortcut(e: KeyboardEvent) {
      if (e.defaultPrevented || e.altKey || !(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      if (document.querySelector('dialog[open]:not(.eq-dialog)')) return;
      if (
        e.target instanceof Element &&
        e.target.closest('textarea, [contenteditable], input:not([type=range],[type=checkbox],[type=radio])') &&
        e.target !== field
      )
        return;
      e.preventDefault();
      field?.blur();
      if (key === 'y' || e.shiftKey) redo();
      else undo();
    }
    window.addEventListener('pointerdown', start, true);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('focusin', focus);
    window.addEventListener('focusout', blur);
    window.addEventListener('blur', finish);
    window.addEventListener('keydown', keyStart, true);
    window.addEventListener('keyup', keyEnd);
    window.addEventListener('keydown', shortcut);
    return () => {
      window.removeEventListener('pointerdown', start, true);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('focusin', focus);
      window.removeEventListener('focusout', blur);
      window.removeEventListener('blur', finish);
      window.removeEventListener('keydown', keyStart, true);
      window.removeEventListener('keyup', keyEnd);
      window.removeEventListener('keydown', shortcut);
      finish();
    };
  }, []);
}
