import { pulse } from '../../lib/console/tempo';
import { isKit } from '../../lib/console/instrument';
import { useState, type ChangeEvent } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, Cable, Unplug } from 'lucide-react';
import { Dialog } from './Controls';
import { MidiMessage } from './MidiKeyboard';
import {
  chooseMidiChannel,
  chooseMidiInput,
  connectMidi,
  panic,
  disconnectMidi,
  performanceUpdate,
  usePerformance,
} from '../../lib/console/midiPerformance';
import { midiFileLimit, readMidi, writeMidi } from '../../lib/console/midiFile';
import { type MidiNote } from '../../lib/console/instrument';
import { type Track } from '../../lib/console/model';
import { performedNotes } from '../../lib/console/midiDevices';
import { session, useConsole } from '../../lib/console/session';
import { transport, useTransport } from '../../lib/console/transport';

type Props = { track: Track; close: () => void; add: (notes: MidiNote[]) => boolean; showKeys: () => void };

export default function MidiPorts({ track, close, add, showKeys }: Props) {
  const listening = usePerformance((s) => s.listening);
  const device = usePerformance((s) => s.device);
  const ports = usePerformance((s) => s.ports);
  const connecting = usePerformance((s) => s.connecting);
  const channel = usePerformance((s) => s.channel);
  const active = useTransport((s) => s.midi);
  const [origin, setOrigin] = useState('start');
  const output = useConsole((s) => performedNotes(track, s.project));
  const [source, chooseSource] = useState(output.length ? 'output' : 'raw');
  const notes = source === 'output' ? output : track.instrument.notes;
  const [loading, setLoading] = useState(false);
  function error(reason: unknown) {
    performanceUpdate({ warning: reason instanceof Error ? reason.message : 'Unable to read this MIDI file.' });
  }
  async function load(e: ChangeEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.item(0);
    e.currentTarget.value = '';
    if (!file) return;
    setLoading(true);
    try {
      if (file.size > midiFileLimit) throw new Error('Choose a MIDI file up to 8 MB.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const notes = readMidi(bytes, origin === 'cursor' ? transport().seconds : 0, session().project.tempo);
      if (transport().midi || !session().project.tracks.some((t) => t.id === track.id))
        throw new Error('Return to your instrument before importing.');
      if (add(notes)) close();
    } catch (reason) {
      error(reason);
    } finally {
      setLoading(false);
    }
  }
  function save() {
    try {
      const project = session().project;
      const data = writeMidi(notes, pulse(project), project.beats, isKit(track.instrument));
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([data], { type: 'audio/midi' }));
      link.download = track.name.replace(/[\\/:*?"<>|]/g, '-') + '.mid';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    } catch (reason) {
      error(reason);
    }
  }

  return (
    <Dialog className="midi-ports" close={close} icon={<Cable />} title="MIDI input & files">
      <MidiMessage />
      <h3>External keyboard</h3>
      {!navigator.requestMIDIAccess ? (
        <>
          <p className="midi-help">
            Web MIDI input is unavailable in this browser. Use the on-screen keys or computer keyboard, or import a MIDI
            file.
          </p>
          <button className="midi-ops" onClick={showKeys}>
            Open playable keys
          </button>
        </>
      ) : (
        <>
          {listening ? (
            <div className="midi-ports-row">
              <label>
                Input
                <select
                  aria-label="MIDI input device"
                  value={device ?? ''}
                  onChange={(e) => void chooseMidiInput(e.target.value)}
                >
                  <option value="">None</option>
                  {ports.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Channel
                <select
                  aria-label="MIDI channel"
                  value={channel}
                  onChange={(e) => chooseMidiChannel(Number(e.target.value))}
                >
                  <option value={-1}>All</option>
                  {Array.from({ length: 16 }, (_, n) => (
                    <option key={n} value={n}>
                      {n + 1}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
          <p className="midi-help">
            {listening && !ports.length
              ? 'No ports detected. Connect a MIDI keyboard, then choose its input.'
              : 'Play notes with velocity, sustain, pitch bend (±2 semitones) and modulation (CC1). Disconnect or leave Console to stop listening.'}
          </p>
          <button className="midi-ops" onClick={listening || connecting ? disconnectMidi : () => void connectMidi()}>
            {listening || connecting ? <Unplug size={15} /> : <Cable size={15} />}
            {connecting ? 'Cancel connection' : listening ? 'Disconnect MIDI' : 'Connect MIDI input'}
          </button>
        </>
      )}
      <button className="midi-ops" onClick={panic}>
        All live notes off
      </button>
      <hr />
      <h3>MIDI files</h3>
      <label>
        Insert at
        <select value={origin} onChange={(e) => setOrigin(e.target.value)}>
          <option value="start">Track start</option>
          <option value="cursor">Playhead</option>
        </select>
      </label>
      {output !== track.instrument.notes && (
        <label>
          Export notes
          <select value={source} onChange={(e) => chooseSource(e.target.value)}>
            <option value="output">MIDI output · {output.length} notes</option>
            <option value="raw">Piano roll · {track.instrument.notes.length} notes</option>
          </select>
        </label>
      )}
      <p className="midi-help">
        Import merges the file’s notes into this instrument using their original timing. Export saves this track’s notes
        at the project tempo.
      </p>
      <div className="midi-ports-buttons">
        <label className="midi-ops" aria-disabled={active || loading}>
          <ArrowDownToLine size={15} />
          {loading ? 'Reading…' : 'Import .mid'}
          <input
            aria-label="Import MIDI file"
            type="file"
            accept=".mid,.midi,audio/midi,audio/x-midi"
            disabled={active || loading}
            onChange={(e) => void load(e)}
          />
        </label>
        <button className="midi-ops" disabled={!notes.length || active} onClick={save}>
          <ArrowUpFromLine size={15} />
          Export .mid
        </button>
      </div>
    </Dialog>
  );
}
