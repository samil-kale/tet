import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { AgentSessionInfo, SessionProvider } from "../agent";
import {
  collectSessions,
  forgetMissing,
  nonEmptyString,
  parseLine,
  READ_CONCURRENCY,
  requireTitle,
  scanTranscriptHead,
  timestampOf,
  truncateTitle,
  watchTranscriptDir,
} from "../transcript";
import { runAgent } from "../ask";
import { agentEnv } from "../homes";
import { mapLimited } from "../../util/async";
import { writeIfChanged } from "../../util/generated-file";
import { removeInside, samePath } from "../../util/path-inside";

/** Its index of every conversation, in WAL mode. */
const SUMMARIES = "conversation_summaries.db";

/** `conversations clean` also compacts the index. */
const DELETE_TIMEOUT_MS = 30_000;

/** A CLI starting or quitting locks the index for a moment, readers too. Short, since the wait blocks
 *  the main process. */
const LOCK_TIMEOUT_MS = 500;

/**
 * Antigravity CLI keeps its conversations under `~/.gemini/antigravity-cli`, which no variable moves:
 *
 * - `conversation_summaries.db`: a row per conversation; the first of `workspace_uris` is the folder
 *   it was started in, a subagent's names its parent
 * - `annotations/<id>.pbtxt`: what the user sets, the title among it, in protobuf's text format. The
 *   index takes it over only once the CLI opens the conversation, so the file is read first
 * - `brain/<id>/.system_generated/logs/transcript_full.jsonl`: the transcript
 */
export const antigravitySessionProvider: SessionProvider = {
  home: () => path.join(os.homedir(), ".gemini", "antigravity-cli"),
  resumeArgs: (sessionId) => ["--conversation", sessionId],
  at: (home, cwd, executable) => ({
    list: () => listIn(home, cwd),
    remove: (sessionId) => removeIn(home, executable, sessionId),
    rename: (sessionId, title) => renameIn(home, sessionId, title),
    files: (sessionId) => {
      const file = transcriptFile(home, sessionId);
      return Promise.resolve(fs.existsSync(file) ? [file] : []);
    },
    // Not the index's `-shm`, which a listing itself writes.
    watch: (onChange) =>
      watchTranscriptDir(
        home,
        () => Promise.resolve(fs.existsSync(home) ? home : undefined),
        (filename) => filename === SUMMARIES || filename === `${SUMMARIES}-wal`,
        onChange,
      ),
  }),
};

function transcriptFile(home: string, sessionId: string): string {
  return path.join(home, "brain", sessionId, ".system_generated", "logs", "transcript_full.jsonl");
}

function annotationsFile(home: string, sessionId: string): string {
  return path.join(home, "annotations", `${sessionId}.pbtxt`);
}

interface SummaryRow {
  conversation_id: string;
  title: string;
  preview: string;
  workspace_uris: string;
  last_modified_time: string;
  last_user_input_time: string;
}

/** The index's rows `where` picks; [] where there is no index yet. */
function readIndex(home: string, where: string, ...values: string[]): SummaryRow[] {
  const file = path.join(home, SUMMARIES);
  if (!fs.existsSync(file)) {
    return [];
  }
  const db = new DatabaseSync(file, { readOnly: true, timeout: LOCK_TIMEOUT_MS });
  try {
    return db
      .prepare(
        `SELECT conversation_id, title, preview, workspace_uris, last_modified_time, last_user_input_time
         FROM conversation_summaries WHERE ${where}`,
      )
      .all(...values) as unknown as SummaryRow[];
  } finally {
    db.close();
  }
}

/** Subagents' conversations are left out, and those of a run without a terminal (`AgentAsk`). */
function readSummaries(home: string): SummaryRow[] {
  return readIndex(home, "parent_conversation_id = '' AND non_top_level = 0");
}

/** Whether a row's conversation was started in `cwd`. */
function startedIn(row: SummaryRow, cwd: string): boolean {
  try {
    const uris: unknown = JSON.parse(row.workspace_uris);
    const first: unknown = Array.isArray(uris) ? uris[0] : undefined;
    return typeof first === "string" && samePath(fileURLToPath(first), cwd);
  } catch {
    // No folder of this machine (a remote one's URI).
    return false;
  }
}

/** The index writes `2026-01-02 03:04:05.678+00:00`, and the year 1 for a time not set: a conversation
 *  has none before its first prompt. */
function rowTime(value: string): number | undefined {
  const ms = timestampOf(value.replace(" ", "T"));
  return ms !== undefined && ms > 0 ? ms : undefined;
}

function listIn(home: string, cwd: string): Promise<AgentSessionInfo[]> {
  return collectSessions("antigravity", async () => {
    const rows = readSummaries(home).filter((row) => startedIn(row, cwd));
    return mapLimited(rows, READ_CONCURRENCY, async (row): Promise<AgentSessionInfo> => {
      const id = row.conversation_id;
      const title = titleIn(await readAnnotations(home, id)) ?? nonEmptyString(row.title);
      const updatedAt = rowTime(row.last_modified_time) ?? 0;
      return {
        id,
        title: truncateTitle(title ?? row.preview),
        updatedAt,
        createdAt:
          (await createdAtOf(transcriptFile(home, id))) ??
          rowTime(row.last_user_input_time) ??
          (await folderCreatedAt(home, id)) ??
          updatedAt,
        // The CLI names a conversation after its first prompt.
        provisionalTitle: title === undefined,
      };
    });
  });
}

/** The first step's time, which never changes. */
interface TranscriptHead {
  createdAt?: number;
}

const headCache = new Map<string, { size: number; head: TranscriptHead }>();

/** Undefined where there is no transcript yet. */
async function createdAtOf(file: string): Promise<number | undefined> {
  const known = headCache.get(file)?.head.createdAt;
  if (known !== undefined) {
    return known;
  }
  try {
    const { size } = await fs.promises.stat(file);
    const head = await scanTranscriptHead(file, size, headCache, {
      label: "antigravity",
      create: (): TranscriptHead => ({}),
      read: (line, read) => {
        read.createdAt = timestampOf(parseLine(line)?.created_at);
        return true;
      },
    });
    return head.createdAt;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

/** When the CLI made the conversation's folder, which it does before the first prompt. */
async function folderCreatedAt(home: string, sessionId: string): Promise<number | undefined> {
  try {
    return (await fs.promises.stat(path.join(home, "brain", sessionId))).birthtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

/** "" where the user set nothing yet. */
async function readAnnotations(home: string, sessionId: string): Promise<string> {
  try {
    return await fs.promises.readFile(annotationsFile(home, sessionId), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

/** Every string of the text format, the title's with its field name: strings are taken whole, so one
 *  that reads `title:` is no title. */
const STRINGS = /(\btitle:\s*)?"((?:[^"\\]|\\.)*)"/g;

function titleField(annotations: string): RegExpExecArray | undefined {
  return [...annotations.matchAll(STRINGS)].find((match) => match[1] !== undefined);
}

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t" };

function titleIn(annotations: string): string | undefined {
  return nonEmptyString(titleField(annotations)?.[2].replace(/\\(.)/g, (_, char: string) => ESCAPES[char] ?? char));
}

/** As the CLI's `/rename`, whose other annotations stay. A running CLI shows the name from its next
 *  turn on and never writes over it. */
async function renameIn(home: string, sessionId: string, title: string): Promise<void> {
  // One line, as the CLI's own input takes it.
  const wanted = requireTitle(title).replace(/\s+/g, " ");
  if (!readSummaries(home).some((row) => row.conversation_id === sessionId)) {
    throw new Error("agy session not found");
  }
  const annotations = await readAnnotations(home, sessionId);
  const field = `title:"${wanted.replace(/["\\]/g, "\\$&")}"`;
  const old = titleField(annotations);
  const file = annotationsFile(home, sessionId);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  writeIfChanged(
    file,
    old ? annotations.slice(0, old.index) + field + annotations.slice(old.index + old[0].length) : `${field}  ${annotations}`,
  );
}

/** The CLI drops the conversation with its subagents' but leaves its transcript and annotations. An
 *  unknown id fails like any other failure, so the index says whether it is gone. Run from the
 *  sessions' folder: the repository's or worktree's may be gone, and the id alone names it. */
async function removeIn(home: string, executable: string, sessionId: string): Promise<void> {
  // Any row: one a listing leaves out is removed too (`AgentAsk.kept`).
  const listed = (): boolean => readIndex(home, "conversation_id = ?", sessionId).length > 0;
  if (listed()) {
    try {
      await runAgent("agy", executable, home, agentEnv({}), ["conversations", "clean", "--yes", sessionId], DELETE_TIMEOUT_MS);
    } catch (error) {
      if (listed()) {
        throw error;
      }
    }
  }
  const brain = path.join(home, "brain", sessionId);
  await removeInside(home, brain, true);
  await removeInside(home, annotationsFile(home, sessionId));
  forgetMissing(brain, [], [headCache]);
}
