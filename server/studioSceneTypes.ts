/**
 * One scene of a video project. It lives here, outside the provider files, because both the model path
 * (server/gemini.ts, through server/ai/) and the free path (a book turned into scenes with no model) need the
 * same shape, and only server/ai/ is allowed to reach a provider module.
 */
export interface StudioScene {
  sceneId: string;
  order: number;
  title: string;
  narrationText: string;
  subtitleText: string;
  visualPrompt: string;
  visualMotif:
    | 'mosque_arch'
    | 'manuscript_scroll'
    | 'desert_horizon'
    | 'crescent_lantern'
    | 'caravan_map'
    | 'justice_scale'
    | 'palm_courtyard'
    | 'timeline_milestone';
  statHighlight?: string;
  timelineYear?: string;
  sourceCitation: string;
  durationSec: number;
  backdropImage?: string;
  audioUrl?: string;
}
