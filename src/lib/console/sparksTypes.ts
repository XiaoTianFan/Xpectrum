// The original monophonic model used the project key 'melody'. Keep it
// readable in old sessions. New controls have neutral defaults if absent.
export const parts = { melody: 'Melody', bass: 'Bass', percussion: 'Percussion' };
export const drumStyles = {
  rock: 'Pop & rock',
  funk: 'Funk & soul',
  hiphop: 'Hip-hop',
  jazz: 'Jazz',
  latin: 'Latin & Afro',
};
export const cymbalChoices = { auto: 'Auto', hats: 'Hi-hats', ride: 'Ride', none: 'None' };
export const ghostLevels = { off: 'Off', light: 'Light', natural: 'Natural', bold: 'Accented' };
export const bassStyles = { anchor: 'Foundation', walk: 'Walking', octave: 'Octaves', funk: 'Syncopated' };
export const contours = { free: 'Natural', rise: 'Rising', fall: 'Falling', arch: 'Arch', wave: 'Waves' };
export const drumNames = ['Kick', 'Snare', 'Closed hat', 'Open hat', 'Ride', 'Crash', 'Low tom', 'High tom'];
export const drumPitches = [36, 38, 42, 46, 51, 49, 43, 50];
export type DrumHit = { voice: number; velocity: number; delay: number };
export type Guide = { name: string; degrees: number[]; beats: number; start: number };
export type SparksOptions = {
  part?: keyof typeof parts;
  contour?: keyof typeof contours;
  span?: number;
  motif?: number;
  guide?: Guide;
  pull?: number;
  bassStyle?: keyof typeof bassStyles;
  passing?: number;
  leaps?: number;
  syncopation?: number;
  cymbal?: keyof typeof cymbalChoices;
  ghosts?: keyof typeof ghostLevels;
  drumStyle?: keyof typeof drumStyles;
  anchor?: number;
  fill?: number;
  feel?: number;
  groove?: DrumHit[][];
  accents?: number[];
};
export function guideDegree(guide: Guide | undefined, beat: number) {
  if (!guide) return 0;
  const index = Math.floor(beat / guide.beats + 1e-7),
    n = guide.degrees.length;
  return guide.degrees[((index % n) + n) % n];
}
