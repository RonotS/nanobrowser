// A chat the panel opens for one thing (2026-12-01): a video's revision chat. Its topic is checked when it arrives from
// the panel, names the chat "Revision: <client> v<n>", and finds the same chat again for the same video.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import {
  checkTopic,
  closeDb,
  createConversation,
  findTopicConversation,
  getConversation,
  isTopicChat,
  topicTitle,
  updateConversation,
} from '../index';
import type { ConversationTopic } from '../types';

afterEach(async () => {
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
});

const topic = (over: Partial<ConversationTopic> = {}): ConversationTopic => ({
  kind: 'video-revision',
  jobId: 'cmx4j4v3q01bl0fqhu8b3yp8i',
  rootId: 'cmx4j4v3q01bl0fqhu8b3yp8i',
  client: 'BathPlanet',
  version: 1,
  ...over,
});

describe('a revision topic', () => {
  it('is kept to what it may hold', () => {
    expect(checkTopic(topic())).toEqual(topic());
    expect(checkTopic({ ...topic(), client: '  The   Shower Guys ', version: 3, extra: 'x' })).toEqual(
      topic({ client: 'The Shower Guys', version: 3 }),
    );
    expect(checkTopic({ kind: 'video-revision', jobId: 'j2', rootId: 'j1' })).toEqual({
      kind: 'video-revision',
      jobId: 'j2',
      rootId: 'j1',
    });
    expect(checkTopic({ ...topic(), kind: 'meeting' })).toBeNull();
    expect(checkTopic({ ...topic(), jobId: '../../etc' })).toBeNull();
    expect(checkTopic({ ...topic(), rootId: '' })).toBeNull();
    expect(checkTopic({ ...topic(), version: -1 })).toEqual(topic({ version: undefined }));
    expect(checkTopic(null)).toBeNull();
    expect(checkTopic('video-revision')).toBeNull();
  });

  it('names the chat by client and version', () => {
    expect(topicTitle(topic())).toBe('Revision: BathPlanet v1');
    expect(topicTitle(topic({ client: undefined, version: undefined }))).toBe('Revision: ad video v1');
  });

  it('matches the same video whatever version it was opened on, never a temporary chat', () => {
    expect(isTopicChat({ topic: topic({ jobId: 'v2', version: 2 }) }, topic())).toBe(true);
    expect(isTopicChat({ topic: topic({ rootId: 'other' }) }, topic())).toBe(false);
    expect(isTopicChat({ topic: topic(), temporary: true }, topic())).toBe(false);
    expect(isTopicChat({}, topic())).toBe(false);
  });
});

describe('a revision chat', () => {
  it('is created with its topic and title, and found again for the same video', async () => {
    const plain = await createConversation({ mode: 'ask' });
    const chat = await createConversation({ mode: 'ask', topic: topic(), title: topicTitle(topic()) });
    expect(await getConversation(chat.id)).toMatchObject({ title: 'Revision: BathPlanet v1', topic: topic() });
    expect(plain.topic).toBeUndefined();
    // Asked again on version 2 of the same video: the same chat.
    expect((await findTopicConversation(topic({ jobId: 'v2', version: 2 })))?.id).toBe(chat.id);
    // Another video: none.
    expect(await findTopicConversation(topic({ jobId: 'x', rootId: 'x' }))).toBeUndefined();
  });

  it('finds the newest when there are two, and never a temporary one', async () => {
    const first = await createConversation({ mode: 'ask', topic: topic() });
    await new Promise(r => setTimeout(r, 5));
    const second = await createConversation({ mode: 'ask', topic: topic() });
    await updateConversation(second.id, { title: 'newer' });
    expect((await findTopicConversation(topic()))?.id).toBe(second.id);
    await createConversation({ mode: 'ask', topic: topic({ rootId: 'temp', jobId: 'temp' }), temporary: true });
    expect(await findTopicConversation(topic({ rootId: 'temp', jobId: 'temp' }))).toBeUndefined();
    expect(first.id).not.toBe(second.id);
  });
});
