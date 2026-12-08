import fs from 'node:fs';

export interface CaptionSegment {
  start: number;
  end: number;
  text: string;
}

/** Splits narration into short readable phrases (sentence marks first, then word wrap). */
export function splitCaptionPhrases(text: string, maxChars = 34): string[] {
  const clean = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.!?؟،؛:,;])\s+/).filter(Boolean);
  const phrases: string[] = [];
  for (const sentence of sentences) {
    let line = '';
    for (const word of sentence.split(' ')) {
      if (line && (line + ' ' + word).length > maxChars) {
        phrases.push(line);
        line = word;
      } else {
        line = line ? `${line} ${word}` : word;
      }
    }
    if (line) phrases.push(line);
  }
  return phrases;
}

/** Times phrases across a scene proportionally to their length (works without any speech recognition). */
export function timeCaptionPhrases(phrases: string[], durationSec: number, padSec = 0.25): CaptionSegment[] {
  if (phrases.length === 0 || !(durationSec > 0)) return [];
  const start = Math.min(padSec, durationSec / 4);
  const span = Math.max(0.5, durationSec - start * 2);
  const total = phrases.reduce((a, p) => a + p.length, 0) || 1;
  let cursor = start;
  return phrases.map((text) => {
    const len = (text.length / total) * span;
    const seg = { start: cursor, end: cursor + len, text };
    cursor += len;
    return seg;
  });
}

function assTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s - h * 3600 - m * 60;
  return `${h}:${String(m).padStart(2, '0')}:${rest.toFixed(2).padStart(5, '0')}`;
}

function assEscape(text: string): string {
  return text.replace(/\\/g, '').replace(/[{}]/g, '').replace(/[\r\n]+/g, ' ');
}

/** ASS subtitle file text; libass does Arabic shaping and right-to-left ordering. */
export function buildAss(segments: CaptionSegment[], width: number, height: number, fontName = 'Noto Sans Arabic'): string {
  const baseFont = Math.round(Math.min(width, height) * 0.052);
  const minFont = Math.max(12, Math.round(baseFont * 0.62));
  const marginV = Math.round(height * (height > width ? 0.16 : 0.09));
  const marginH = Math.round(width * 0.08);
  const usable = Math.max(120, width - marginH * 2);

  const wrapAt = (text: string, font: number): string[] => {
    const perLine = Math.max(10, Math.floor(usable / (font * 0.56)));
    const words = text.split(' ').filter(Boolean);
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
      if (line && (line + ' ' + word).length > perLine) {
        lines.push(line);
        line = word;
      } else {
        line = line ? `${line} ${word}` : word;
      }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [text];
  };

  // A sentence is never shown in pieces: one cue carries the whole quote. The font shrinks until
  // the sentence fits the safe width on one line, and only if it still does not fit at the floor
  // does it wrap onto two lines. Splitting a hadith or a verse across time would deliver it in
  // fragments, which is worse than any layout problem.
  interface Cue { start: number; end: number; lines: string[]; font: number; }
  const cues: Cue[] = [];
  for (const seg of segments) {
    // Prefer the base size on up to three lines; shrink only when three lines at that size
    // still overflow, so a full hadith or verse stays whole on screen.
    let font = baseFont;
    let lines = wrapAt(seg.text, font);
    while (lines.length > 3 && font > minFont) {
      font -= 1;
      lines = wrapAt(seg.text, font);
    }
    if (lines.length <= 3) {
      cues.push({ start: seg.start, end: seg.end, lines, font });
      continue;
    }
    // Still too long at the floor: keep the sentence whole but split it in time, two lines per
    // cue, so no word is ever dropped.
    const total = lines.reduce((a, l) => a + l.length, 0) || 1;
    const span = Math.max(0.4, seg.end - seg.start);
    let cursor = seg.start;
    for (let i = 0; i < lines.length; i += 3) {
      const group = lines.slice(i, i + 3);
      const len = (group.join(' ').length / total) * span;
      cues.push({ start: cursor, end: cursor + len, lines: group, font });
      cursor += len;
    }
  }

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    // BorderStyle 3 = opaque box behind the text, so white text stays readable on a white page.
    // Shadow 0 and a 4px outline keep a single crisp copy of each glyph.
    `Style: Default,${fontName},${baseFont},&H00FFFFFF,&H00FFFFFF,&H00000000,&HCC000000,-1,0,0,0,100,100,0,0,3,4,0,2,${marginH},${marginH},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const events: string[] = [];
  for (const cue of cues) {
    const lineH = Math.round(cue.font * 1.3);
    // Every line is its own event, centred on the same x with an explicit position. A hard line
    // break inside one event made libass draw the second line's box off-centre, and two events
    // at different margins drifted the same way; \pos pins both lines to the same centre.
    cue.lines.forEach((line, i) => {
      const lift = (cue.lines.length - 1 - i) * lineH;
      const y = height - marginV - lift;
      const x = Math.round(width / 2);
      const text = `{\\an2\\pos(${x},${y})\\fs${cue.font}}${assEscape(line)}`;
      events.push(`Dialogue: 0,${assTime(cue.start)},${assTime(cue.end)},Default,,0,0,0,,${text}`);
    });
  }
  return [...header, ...events, ''].join('\n');
}

export function writeAssFile(filePath: string, segments: CaptionSegment[], width: number, height: number): void {
  fs.writeFileSync(filePath, buildAss(segments, width, height), 'utf8');
}

export function resolveFontsDir(): string | null {
  const candidates = [process.env.CAPTION_FONTS_DIR, '/usr/share/fonts/truetype/noto', '/usr/share/fonts/opentype/noto', '/usr/share/fonts'];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

/** SRT clock: `HH:MM:SS,mmm` (the format every player and YouTube expects). */
export function srtTime(sec: number): string {
  const total = Math.max(0, sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  const ms = Math.round((total - Math.floor(total)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export interface SrtResult {
  srt: string;
  segments: CaptionSegment[];
  totalSec: number;
}

/**
 * A subtitle file for a whole video, built from the scenes themselves: each scene's text is split into readable
 * phrases and timed across that scene, and the scenes follow each other on one timeline. No speech recognition,
 * no model, no cost, and the words are exactly the words on screen.
 */
export function srtFromScenes(scenes: Array<{ text: string; durationSec: number }>, maxChars = 42): SrtResult {
  const segments: CaptionSegment[] = [];
  let cursor = 0;
  for (const scene of scenes) {
    const duration = Math.max(1, Number(scene.durationSec) || 1);
    const phrases = splitCaptionPhrases(scene.text, maxChars);
    for (const seg of timeCaptionPhrases(phrases, duration)) {
      segments.push({ start: cursor + seg.start, end: cursor + seg.end, text: seg.text });
    }
    cursor += duration;
  }
  const lines: string[] = [];
  segments.forEach((seg, i) => {
    lines.push(String(i + 1), `${srtTime(seg.start)} --> ${srtTime(seg.end)}`, seg.text, '');
  });
  return { srt: lines.join('\n'), segments, totalSec: cursor };
}

export function writeSrtFile(filePath: string, result: SrtResult): void {
  fs.writeFileSync(filePath, result.srt, 'utf8');
}
