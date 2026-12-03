// Audio for the voice agent: the microphone, and how loud each side is for the wave. The call's audio itself goes
// over WebRTC (src/side-panel/voice-agent.ts); nothing here records or keeps it.

/** How loud a stretch of audio is, 0 to 1: its RMS, scaled so speech reaches the top. */
export function loudness(samples: Float32Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.min(1, Math.sqrt(sum / samples.length) * 4);
}

/** A level meter: connect a source to `node`, read `level()`. */
export function meter(context: AudioContext): { node: AnalyserNode; level: () => number } {
  const node = context.createAnalyser();
  node.fftSize = 1024;
  const buffer = new Float32Array(node.fftSize);
  return {
    node,
    level: () => {
      node.getFloatTimeDomainData(buffer);
      return loudness(buffer);
    },
  };
}

/** Why the microphone could not start: not allowed, missing, or another failure. */
export type MicError = 'not-allowed' | 'no-microphone' | 'error';

/** The microphone, with echo cancellation, or why it could not be opened. */
export async function openMicrophone(): Promise<MediaStream | MicError> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (error) {
    const name = (error as Error).name;
    if (name === 'NotAllowedError' || name === 'SecurityError') return 'not-allowed';
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no-microphone';
    return 'error';
  }
}
