// A file-backed checkpointer for the pipeline graph (docs/agent-graph.md): LangGraph's MemorySaver, with each thread persisted to
// graph/threads/<threadId>.json in the PRIVATE data folder, so a thread survives between command-line runs and the console.
// A thread file holds the lead and every agent's summary, so it is prospect data: a folder inside the repository is refused.
// The saver reads a thread from disk the first time it is asked about it and rewrites the file after every change; make a new
// saver per operation (src/graph/pipeline.mjs does) and it always starts from what is on disk.
import { join } from 'node:path';
import { MemorySaver } from '@langchain/langgraph';
import { insideRepo } from '../paths.mjs';
import { readJson, writeJson, listFiles, safeId } from '../store.mjs';

export const THREADS_REL = 'graph/threads';
const FILE_VERSION = 1;

const toBase64 = (bytes) => Buffer.from(bytes).toString('base64');
const fromBase64 = (text) => new Uint8Array(Buffer.from(String(text), 'base64'));
const threadOfKey = (key) => JSON.parse(key)[0];

export function assertPrivateDir(dir) {
  if (typeof dir !== 'string' || !dir.trim()) throw new Error('The private data folder (dir) is required.');
  if (insideRepo(dir)) throw new Error('The data folder is inside the repository. A pipeline thread holds lead and deal detail and must be written outside it.');
  return dir;
}

export const threadPath = (dir, threadId) => join(assertPrivateDir(dir), THREADS_REL, `${safeId(threadId)}.json`);
export const storedThreadIds = (dir) => listFiles(join(assertPrivateDir(dir), THREADS_REL), '.json').map((f) => f.replace(/\.json$/, ''));

export class FileSaver extends MemorySaver {
  #dir;
  #loaded = new Set();

  constructor(dir) {
    super();
    this.#dir = assertPrivateDir(dir);
  }

  // Reads one thread into memory, once. A file from another version is refused rather than half-read.
  #load(threadId) {
    if (threadId === undefined || this.#loaded.has(threadId)) return;
    const doc = readJson(threadPath(this.#dir, threadId), null);
    this.#loaded.add(threadId);
    if (!doc) return;
    if (doc.version !== FILE_VERSION || doc.threadId !== threadId) throw new Error(`The thread file for "${threadId}" is not one this version can read (version ${doc.version}).`);
    const namespaces = Object.create(null);
    for (const [ns, checkpoints] of Object.entries(doc.checkpoints ?? {})) {
      namespaces[ns] = Object.create(null);
      for (const [id, [checkpoint, metadata, parentId]] of Object.entries(checkpoints)) namespaces[ns][id] = [fromBase64(checkpoint), fromBase64(metadata), parentId ?? undefined];
    }
    this.storage[threadId] = namespaces;
    for (const [key, inner] of Object.entries(doc.writes ?? {})) {
      this.writes[key] = Object.create(null);
      for (const [innerKey, [taskId, channel, value, taskPath]] of Object.entries(inner)) this.writes[key][innerKey] = [taskId, channel, fromBase64(value), taskPath ?? ''];
    }
  }

  // The whole thread, atomically (src/store.mjs writes to a temporary file and renames it).
  #save(threadId) {
    const checkpoints = {};
    for (const [ns, byId] of Object.entries(this.storage[threadId] ?? {})) {
      checkpoints[ns] = Object.fromEntries(Object.entries(byId).map(([id, [checkpoint, metadata, parentId]]) => [id, [toBase64(checkpoint), toBase64(metadata), parentId ?? null]]));
    }
    const writes = {};
    for (const [key, inner] of Object.entries(this.writes)) {
      if (threadOfKey(key) !== threadId) continue;
      writes[key] = Object.fromEntries(Object.entries(inner).map(([innerKey, [taskId, channel, value, taskPath]]) => [innerKey, [taskId, channel, toBase64(value), taskPath ?? '']]));
    }
    writeJson(threadPath(this.#dir, threadId), { version: FILE_VERSION, threadId, checkpoints, writes });
  }

  async getTuple(config) {
    this.#load(config.configurable?.thread_id);
    return super.getTuple(config);
  }

  async *list(config, options) {
    // Listing without a thread id would mean every thread on disk; the index (src/graph/view.mjs) answers that, not the saver.
    if (config.configurable?.thread_id === undefined) throw new Error('FileSaver lists one thread at a time: give a thread_id.');
    this.#load(config.configurable.thread_id);
    yield* super.list(config, options);
  }

  async put(config, checkpoint, metadata) {
    const threadId = config.configurable?.thread_id;
    this.#load(threadId);
    const saved = await super.put(config, checkpoint, metadata);
    this.#save(threadId);
    return saved;
  }

  async putWrites(config, writes, taskId, taskPath) {
    const threadId = config.configurable?.thread_id;
    this.#load(threadId);
    await super.putWrites(config, writes, taskId, taskPath);
    this.#save(threadId);
  }

  async getDeltaChannelHistory(options) {
    this.#load(options?.config?.configurable?.thread_id);
    return super.getDeltaChannelHistory(options);
  }

  // Removing a thread file is a principal's act on the data folder, not something a graph run does.
  async deleteThread() {
    throw new Error('A pipeline thread is not deleted through the graph. Remove its file from the private data folder if it must go.');
  }
}
