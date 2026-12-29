import { loadSession, scheduleUpdate, type SessionInfo } from "./session-cost-tracker-core.ts";

export type PublicEvent = {
  type?: string;
  created?: number;
  location?: { directory?: string };
  data?: unknown;
};

const PERSIST = new Set([
  "session.created",
  "session.usage.updated",
  "session.renamed",
]);

type Cached = {
  slug?: string;
  title?: string;
  agent?: string;
  model?: SessionInfo["model"];
  directory?: string;
};

const cache = new Map<string, Cached>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const directoryOf = (value: unknown): string | undefined => {
  if (!isRecord(value) || typeof value.directory !== "string" || !value.directory) {
    return undefined;
  }
  return value.directory;
};

const modelRef = (value: unknown): SessionInfo["model"] | undefined => {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.providerID !== "string") {
    return undefined;
  }
  return { id: value.id, providerID: value.providerID };
};

const tokenUsage = (value: unknown): SessionInfo["tokens"] | undefined => {
  if (!isRecord(value)) return undefined;
  const tokens: NonNullable<SessionInfo["tokens"]> = {};
  if (typeof value.input === "number") tokens.input = value.input;
  if (typeof value.output === "number") tokens.output = value.output;
  if (typeof value.reasoning === "number") tokens.reasoning = value.reasoning;
  if (isRecord(value.cache)) {
    const cacheTokens: NonNullable<NonNullable<SessionInfo["tokens"]>["cache"]> = {};
    if (typeof value.cache.read === "number") cacheTokens.read = value.cache.read;
    if (typeof value.cache.write === "number") cacheTokens.write = value.cache.write;
    if (cacheTokens.read !== undefined || cacheTokens.write !== undefined) {
      tokens.cache = cacheTokens;
    }
  }
  return Object.keys(tokens).length > 0 ? tokens : undefined;
};

export const resetSessionEventCache = (): void => {
  cache.clear();
};

export function projectSessionEvent(event: PublicEvent): SessionInfo | null {
  if (!isRecord(event.data) || typeof event.data.sessionID !== "string") return null;
  const id = event.data.sessionID;
  const directory = directoryOf(event.data.location) ?? event.location?.directory;
  switch (event.type) {
    // A newly loaded plugin may subscribe after session.created has fired.
    case "session.step.started":
      return {
        id,
        agent: typeof event.data.agent === "string" ? event.data.agent : undefined,
        model: modelRef(event.data.model),
        directory,
      };
    case "session.created":
      return {
        id,
        slug: typeof event.data.slug === "string" ? event.data.slug : undefined,
        title: typeof event.data.title === "string" ? event.data.title : undefined,
        agent: typeof event.data.agent === "string" ? event.data.agent : undefined,
        model: modelRef(event.data.model),
        directory,
        time: typeof event.created === "number" ? { created: event.created } : undefined,
      };
    case "session.usage.updated":
      return {
        id,
        cost: typeof event.data.cost === "number" ? event.data.cost : undefined,
        tokens: tokenUsage(event.data.tokens),
      };
    case "session.renamed":
      return {
        id,
        title: typeof event.data.title === "string" ? event.data.title : undefined,
      };
    case "session.model.selected":
      return { id, model: modelRef(event.data.model) };
    case "session.agent.selected":
      return {
        id,
        agent: typeof event.data.agent === "string" ? event.data.agent : undefined,
      };
    case "session.moved":
      return { id, directory };
    default:
      return null;
  }
}

const remember = (info: SessionInfo): void => {
  const prev = cache.get(info.id);
  cache.set(info.id, {
    slug: info.slug || prev?.slug,
    title: info.title ?? prev?.title,
    agent: info.agent ?? prev?.agent,
    model: info.model ?? prev?.model,
    directory: info.directory || prev?.directory,
  });
};

const merge = (projected: SessionInfo): SessionInfo => {
  const prev = cache.get(projected.id);
  return {
    id: projected.id,
    slug: projected.slug || prev?.slug,
    title: projected.title ?? prev?.title,
    agent: projected.agent ?? prev?.agent,
    model: projected.model ?? prev?.model,
    cost: projected.cost,
    tokens: projected.tokens,
    time: projected.time,
    directory: projected.directory || prev?.directory,
  };
};

export async function handleSessionEvent(event: PublicEvent): Promise<void> {
  const projected = projectSessionEvent(event);
  if (!projected) return;
  const info = merge(projected);
  if (!info.model) {
    try {
      const existing = await loadSession(info.id);
      const last = existing?.models.at(-1);
      if (last) {
        info.model = { id: last.model, providerID: last.provider };
        info.agent ??= last.agent;
      }
    } catch {
      // scheduleUpdate reports an unsafe id; missing files stay model-less
    }
  }
  remember(info);
  if (!event.type || !PERSIST.has(event.type)) return;
  try {
    await scheduleUpdate(event.type, info);
  } catch {
    // best-effort cost tracking; never crash opencode
  }
}
