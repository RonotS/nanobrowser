// What a chat is about, when the panel opened it for one thing (ConversationTopic, src/store/types.ts): checked when it
// arrives from the panel, and how it names the chat. Pure, so the worker and the tests share it.
import type { ConversationTopic } from './types';

/** A Command Center job id: a cuid, or the ids the tests use. */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** The topic a panel sent, kept to what it may hold; null when it is not one. */
export function checkTopic(raw: unknown): ConversationTopic | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  if (t.kind !== 'video-revision') return null;
  if (typeof t.jobId !== 'string' || !ID_RE.test(t.jobId)) return null;
  if (typeof t.rootId !== 'string' || !ID_RE.test(t.rootId)) return null;
  const client = typeof t.client === 'string' ? t.client.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  const version =
    typeof t.version === 'number' && Number.isInteger(t.version) && t.version > 0 && t.version < 1000
      ? t.version
      : undefined;
  return {
    kind: 'video-revision',
    jobId: t.jobId,
    rootId: t.rootId,
    ...(client ? { client } : {}),
    ...(version ? { version } : {}),
  };
}

/** The chat's title in Recent tasks: "Revision: BathPlanet v2". */
export function topicTitle(topic: ConversationTopic): string {
  return `Revision: ${topic.client || 'ad video'} v${topic.version ?? 1}`;
}

/** Whether a chat is the one for this topic: the same video, whatever version it was opened on. */
export function isTopicChat(
  conversation: { topic?: ConversationTopic; temporary?: boolean },
  topic: ConversationTopic,
): boolean {
  return (
    !conversation.temporary && conversation.topic?.kind === topic.kind && conversation.topic.rootId === topic.rootId
  );
}
