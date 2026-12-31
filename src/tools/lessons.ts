import { z } from "zod";
import { nextDataRequest, api2Request } from "../client.js";
import { loadConfig } from "../config.js";

// Shapes follow how Skool lessons have been read and written so far: the classroom page holds the course tree,
// and a lesson is written with a flat PUT /courses/{lessonId}. Skool documents neither.

type Metadata = Record<string, unknown> & { title?: string; desc?: string; videoId?: string; resources?: string };
type Lesson = { id: string; state?: number; updatedAt?: string; metadata?: Metadata };
type Node = { course?: Lesson; children?: Node[] };
type Resource = { title: string; file_id?: string; link?: string };

const STATES = { draft: 1, published: 2 } as const;

interface LessonRef {
  community?: string;
  courseSlug: string;
  lessonId: string;
}

const lessonRef = {
  community: z.string().optional().describe("Community slug. Uses the default community if omitted."),
  courseSlug: z.string().describe("The course slug (its 'name') that holds the lesson"),
  lessonId: z.string().describe("The lesson id"),
};

function find(nodes: Node[], id: string): Lesson | undefined {
  for (const node of nodes) {
    if (node.course?.id === id) return node.course;
    const below = find(node.children ?? [], id);
    if (below) return below;
  }
  return undefined;
}

async function readLesson({ community, courseSlug, lessonId }: LessonRef): Promise<Lesson & { metadata: Metadata }> {
  const slug = community || (await loadConfig()).defaultCommunity;
  if (!slug) throw new Error("No community specified and no default community is set");
  // md selects the lesson, which is how its full body comes back.
  const data = (await nextDataRequest(`/${slug}/classroom/${courseSlug}`, {
    group: slug,
    course: courseSlug,
    md: lessonId,
  })) as { pageProps?: { course?: Node } };
  const lesson = find(data.pageProps?.course?.children ?? [], lessonId);
  if (!lesson?.metadata) throw new Error(`Lesson ${lessonId} was not found in course ${courseSlug}`);
  return lesson as Lesson & { metadata: Metadata };
}

function savedResources(metadata: Metadata): Resource[] {
  let saved: unknown;
  try {
    saved = JSON.parse(metadata.resources || "[]");
  } catch {
    saved = null;
  }
  if (!Array.isArray(saved) || !saved.every((r) => r?.title && (r.file_id || r.link))) {
    throw new Error("The lesson's attachments could not be read, so writing it could lose them");
  }
  return saved as Resource[];
}

const stateName = (state?: number) => (state === 1 ? "draft" : state === 2 ? "published" : null);

export const lessonReadTool = {
  name: "skool_lesson_read",
  description:
    "Read one lesson: title, state, body, video and attachments, plus the updatedAt that skool_lesson_update needs.",
  inputSchema: lessonRef,
  async handler(args: LessonRef) {
    const lesson = await readLesson(args);
    const { title, desc, videoId, videoLink, resources } = lesson.metadata;
    return JSON.stringify(
      {
        id: lesson.id,
        state: stateName(lesson.state),
        updatedAt: lesson.updatedAt ?? null,
        title: title ?? null,
        desc: desc ?? null,
        videoId: videoId ?? null,
        videoLink: videoLink ?? null,
        resources: resources ?? null,
      },
      null,
      2,
    );
  },
};

export const lessonUpdateTool = {
  name: "skool_lesson_update",
  description:
    "Change a lesson's title and/or body, keeping its uploaded video and attachments. Read the lesson first and pass its updatedAt. " +
    "A lesson with a linked video (videoLink) is not written. Members see the change at once on a published lesson.",
  inputSchema: {
    ...lessonRef,
    expectedUpdatedAt: z.string().min(1).describe("updatedAt from skool_lesson_read; a lesson changed since is not written"),
    title: z.string().min(1).max(50).optional().describe("New title, at most 50 characters"),
    nodes: z
      .array(z.record(z.unknown()))
      .optional()
      .describe("New body as a TipTap node array, the JSON that follows '[v2]' in desc. Replaces the whole body."),
  },
  async handler(args: LessonRef & { expectedUpdatedAt: string; title?: string; nodes?: Record<string, unknown>[] }) {
    if (args.title === undefined && args.nodes === undefined) throw new Error("Give a title, a body (nodes) or both");
    const current = await readLesson(args);
    if (current.updatedAt !== args.expectedUpdatedAt) {
      throw new Error("Nothing was written: the lesson changed since it was read. Read it again.");
    }
    // The field a write takes for a linked video is not known, so the link cannot be sent back.
    if (current.metadata.videoLink) {
      throw new Error("Nothing was written: this lesson has a linked video that a write could remove. Edit it in Skool.");
    }
    const resources = savedResources(current.metadata);
    const title = args.title ?? current.metadata.title;
    const desc = args.nodes ? `[v2]${JSON.stringify(args.nodes)}` : current.metadata.desc;
    // A title or body the page did not return would be written over with nothing.
    if (typeof title !== "string" || typeof desc !== "string") {
      throw new Error("Nothing was written: Skool did not return the lesson's title or body. Give both, or edit it in Skool.");
    }
    const body: Record<string, unknown> = { title, desc };
    // Skool can remove the video from a lesson written without its video_id.
    if (current.metadata.videoId) body.video_id = current.metadata.videoId;
    if (resources.length) {
      body.update_resources = true;
      body.resources = resources.map(({ title, file_id, link }) => ({ title, file_id, link }));
    }
    await api2Request(`/courses/${args.lessonId}`, { method: "PUT", body });

    const after = await readLesson(args);
    const expected: Metadata = { ...current.metadata, title, desc };
    const differs = [...new Set([...Object.keys(expected), ...Object.keys(after.metadata)])].filter((key) =>
      key === "resources"
        ? JSON.stringify(savedResources(after.metadata)) !== JSON.stringify(resources)
        : JSON.stringify(after.metadata[key] ?? "") !== JSON.stringify(expected[key] ?? ""),
    );
    if (differs.length) {
      throw new Error(`The lesson was written, but reading it back differs in: ${differs.join(", ")}. Check it in Skool.`);
    }
    return JSON.stringify(
      { id: after.id, updatedAt: after.updatedAt ?? null, videoId: after.metadata.videoId ?? null, updated: true },
      null,
      2,
    );
  },
};

export const lessonStateTool = {
  name: "skool_lesson_set_state",
  description: "Set a lesson to draft or published, then read it back. Publishing shows it to members.",
  inputSchema: { ...lessonRef, state: z.enum(["draft", "published"]) },
  async handler(args: LessonRef & { state: keyof typeof STATES }) {
    await readLesson(args);
    await api2Request(`/courses/${args.lessonId}/state?state=${STATES[args.state]}`, { method: "PUT" });
    const after = await readLesson(args);
    if (after.state !== STATES[args.state]) {
      throw new Error(`Skool accepted the request but the lesson still reads ${stateName(after.state) ?? "an unknown state"}`);
    }
    return JSON.stringify({ id: after.id, state: args.state }, null, 2);
  },
};
