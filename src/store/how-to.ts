// Command Center's How To videos in the chat (Aaron 2026-12-07: "map all the how-to videos so when someone asks how to
// access a certain page in the command center, you can refer them to the how-to videos. Make sure that you'll be able
// to play the videos inside Bash AI"). Command Center's how_to_video answers the videos for a page with signed links
// (`play`, `poster`) the panel's <video> can load without a token; the run manager turns each into a `how-to` card.

/** One card's data, as the conversation keeps it (the `how-to` display entry without its id and time). */
export interface HowToCardData {
  videoId: string;
  title: string;
  length: string;
  aspect: string;
  page: { name: string; url: string };
  play: string | null;
  poster: string | null;
}

/** At most this many cards for one answer: a page has one video, rarely two. */
export const MAX_HOW_TO_CARDS = 3;

const text = (x: unknown, max: number) => (typeof x === 'string' ? x.trim().slice(0, max) : '');

/** A link Command Center made: on its own address, or null. Anything else is dropped, never loaded. */
function ownLink(x: unknown, origin: string): string | null {
  if (typeof x !== 'string') return null;
  try {
    const url = new URL(x);
    return url.origin === origin ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * The cards for one how_to_video answer: each video with an id and a title, its links only when they are Command
 * Center's own, its shape only when it is a plain "w / h". `commandCenterUrl` is the signed-in Command Center.
 */
export function howToCards(data: unknown, commandCenterUrl: string): HowToCardData[] {
  let origin: string;
  try {
    origin = new URL(commandCenterUrl).origin;
  } catch {
    return [];
  }
  const videos = (data as { videos?: unknown } | null)?.videos;
  if (!Array.isArray(videos)) return [];
  const out: HowToCardData[] = [];
  for (const v of videos.slice(0, MAX_HOW_TO_CARDS)) {
    const o = (v ?? {}) as Record<string, unknown>;
    const page = (o.page ?? {}) as Record<string, unknown>;
    const videoId = text(o.id, 80);
    const title = text(o.title, 200);
    if (!/^[a-z0-9-]+$/.test(videoId) || !title) continue;
    const aspect = text(o.aspect, 20);
    out.push({
      videoId,
      title,
      length: text(o.length, 40),
      aspect: /^\d{1,2} \/ \d{1,2}$/.test(aspect) ? aspect : '16 / 9',
      page: { name: text(page.name, 200), url: ownLink(page.url, origin) ?? '' },
      play: ownLink(o.play, origin),
      poster: ownLink(o.poster, origin),
    });
  }
  return out;
}

/** Unix seconds a signed link stops working, from its `exp`; 0 when it has none. */
export function linkExpiry(url: string | null): number {
  if (!url) return 0;
  try {
    return Number(new URL(url).searchParams.get('exp')) || 0;
  } catch {
    return 0;
  }
}

/** Whether a card's links need renewing before it plays: none, or less than five minutes left. */
export function linksStale(card: Pick<HowToCardData, 'play'>, nowMs = Date.now()): boolean {
  return linkExpiry(card.play) * 1000 - nowMs < 5 * 60_000;
}
