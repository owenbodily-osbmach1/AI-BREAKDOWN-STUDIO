// Names and places of the configured models and voices. The server fills this from its config file; the page fills it from GET /api/config.
export interface ModelName { id: string; label: string; where: "cloud" | "local"; can?: string[] }
const byId = new Map<string, ModelName>();
let zone: string | undefined;
export const setModels = (list: ModelName[]) => { byId.clear(); for (const m of list) byId.set(norm(m.id), m); };
/** "claude-opus-5.6" in an old log and "claude-opus-5-6" in the config are the same model. */
const norm = (id: string) => (id ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
export const knownModel = (id: string): ModelName | undefined => byId.get(norm(id));
export const isVoice = (id: string) => !!knownModel(id)?.can?.includes("tts");
/** Any spelling of a configured id → that id. Unknown names stay as they are. */
export const voiceId = (name: string): string => knownModel(name)?.id ?? [...byId.values()].find((m) => norm(m.label) === norm(name))?.id ?? name;
/** What the screen shows for a model id or a voice id. */
export const modelName = (id: string): string => knownModel(voiceId(id))?.label ?? id;
/** Times on the board: the configured zone, else the zone of the computer. */
export const setTimeZone = (z?: string) => { zone = z; };
export const timeZone = () => zone;
