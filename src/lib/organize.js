import { walkTree, buildTreeMap, buildBreadcrumb, isFolder } from "./tree.js";
import { chatStream, cancelOrganizeStream } from "./ollama.js";
import { OrganizeCancelledError, isOrganizeCancelled } from "./organizeErrors.js";
import { t } from "./i18n.js";

const TARGET_BATCH_PAYLOAD_CHARS = 10_000;
const MIN_BATCH_SIZE = 20;
const MAX_BATCH_SIZE = 100;

const ORGANIZE_CHAT_OPTS = {
  think: false,
  format: "json",
  numPredict: 1400,
  temperature: 0.1,
  timeoutMs: 180000,
};

const CONTINUATION_CHAT_OPTS = {
  ...ORGANIZE_CHAT_OPTS,
  numPredict: 1200,
};

function bookmarkDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

function compactBookmarkEntry(b) {
  return {
    id: b.id,
    t: (b.title || b.url || "").slice(0, 80),
    d: bookmarkDomain(b.url),
  };
}

export const DEFAULT_ORGANIZE_LANGUAGE = "en";

export const ORGANIZE_LANGUAGES = {
  en: {
    label: "English",
    miscFolder: "Misc",
    defaultSummary: "AI-generated organization proposal.",
    contextAll: (dest) =>
      `Organize all bookmarks; new folders will be created inside "${dest}"`,
    contextFolder: (dest) =>
      `Organize bookmarks in the selected folder; new folders will be created inside "${dest}"`,
    system:
      "JSON generator. Output: one compact JSON object only. Folder names: 1-3 short words with spaces, max 40 characters, clear and readable in English. Never mash or truncate words. Forbidden: markdown, extra text, reasoning.",
    retrySystem: 'Reply only with {"summary":"...","groups":[...]} and nothing else.',
    retrySuffix: "Retry: return ONLY the final JSON, no thinking out loud.",
    buildPrompt: (bookmarks, contextLabel, payloadJson) =>
      `Organize ${bookmarks.length} browser bookmarks. Context: ${contextLabel}.

Return JSON with:
- "summary": one short sentence in English
- "groups": array of folders, each with "name", "bookmarkIds" (string ids), "subfolders" (array, use [] if none)

Rules: unique ids, max 10 groups, subfolders only if needed (max 1 level), use folder "Misc" for leftovers.

Folder names REQUIRED:
- Use 1-3 short words separated by spaces (e.g. "Training Events", "AI Agents", "Style Guides")
- Max 40 characters total
- No symbols (&, /, long dashes)
- NEVER concatenate words (bad: "TrainingEven", "GuidesStanda")
- NEVER truncate mid-word
- Simple readable style: "LaTeX", "Math", "Web Templates", "Stats", "Docs"

Respond with ONLY JSON in one line or compact block. No markdown, no explanations, no reasoning.

Example: {"summary":"By topic","groups":[{"name":"LaTeX","bookmarkIds":["1","2"],"subfolders":[]},{"name":"Web","bookmarkIds":["3"],"subfolders":[]}]}

Bookmarks (id, t=title, d=domain):
${payloadJson}`,
    buildContinuationPrompt: (bookmarks, contextLabel, existingFolders, payloadJson) =>
      `Continue organizing browser bookmarks. Context: ${contextLabel}.

Already created folders (reuse these names when they fit):
${existingFolders.join(", ") || "(none yet)"}

Assign the ${bookmarks.length} bookmarks below to existing folders or create new ones only if needed.

Return JSON with:
- "summary": one short sentence in English (can match prior summary)
- "groups": array with "name", "bookmarkIds" (string ids from THIS batch only), "subfolders" (use [])

Rules: prefer existing folder names; 1-3 words with spaces, max 40 chars; unique ids from this batch only; use "Misc" for leftovers.

Respond with ONLY JSON. No markdown, no explanations.

Bookmarks (id, t=title, d=domain):
${payloadJson}`,
  },
  es: {
    label: "Español",
    miscFolder: "Varios",
    defaultSummary: "Propuesta de organización generada por IA.",
    contextAll: (dest) =>
      `Organizar todos los marcadores; la estructura se creará dentro de "${dest}"`,
    contextFolder: (dest) =>
      `Organizar marcadores de la carpeta seleccionada; la estructura se creará dentro de "${dest}"`,
    system:
      "Generador JSON. Respuesta: solo un objeto JSON compacto. Nombres de carpeta: 1-3 palabras cortas con espacios, max 40 caracteres, claros y legibles en español. Nunca pegar ni truncar palabras. Prohibido: markdown, texto extra, razonamiento.",
    retrySystem: 'Responde únicamente {"summary":"...","groups":[...]} sin otro texto.',
    retrySuffix: "Reintento: devuelve SOLO el JSON final, sin pensar en voz alta.",
    buildPrompt: (bookmarks, contextLabel, payloadJson) =>
      `Organiza ${bookmarks.length} marcadores del navegador. Contexto: ${contextLabel}.

Devuelve JSON con:
- "summary": una frase corta en español
- "groups": array de carpetas, cada una con "name", "bookmarkIds" (ids string), "subfolders" (array, usar [] si no hay)

Reglas: ids únicos, máx 10 grupos, subcarpetas solo si hace falta (máx 1 nivel), carpeta "Varios" para sueltos.

Nombres de carpeta OBLIGATORIOS:
- Usa 1-3 palabras cortas separadas por espacios (ej. "Eventos Training", "Agentes IA", "Guías Estilo")
- Máximo 40 caracteres en total
- Sin símbolos (&, /, guiones largos)
- NUNCA concatenar palabras (mal: "TrainingEven", "GuidesStanda")
- NUNCA truncar a medias
- Estilo simple y legible: "LaTeX", "Matemáticas", "Plantillas Web", "Stats", "Docs"

Responde SOLO el JSON en una sola línea o bloque compacto. Sin markdown, sin explicaciones, sin razonamiento.

Ejemplo: {"summary":"Por tema","groups":[{"name":"LaTeX","bookmarkIds":["1","2"],"subfolders":[]},{"name":"Web","bookmarkIds":["3"],"subfolders":[]}]}

Marcadores (id, t=título, d=dominio):
${payloadJson}`,
    buildContinuationPrompt: (bookmarks, contextLabel, existingFolders, payloadJson) =>
      `Continúa organizando marcadores del navegador. Contexto: ${contextLabel}.

Carpetas ya creadas (reutiliza estos nombres cuando encajen):
${existingFolders.join(", ") || "(ninguna aún)"}

Asigna los ${bookmarks.length} marcadores siguientes a carpetas existentes o crea nuevas solo si hace falta.

Devuelve JSON con:
- "summary": una frase corta en español (puede coincidir con la anterior)
- "groups": array con "name", "bookmarkIds" (solo ids de ESTE lote), "subfolders" (usar [])

Reglas: prioriza nombres existentes; 1-3 palabras con espacios, max 40 caracteres; ids únicos de este lote; "Varios" para sueltos.

Responde SOLO el JSON. Sin markdown, sin explicaciones.

Marcadores (id, t=título, d=dominio):
${payloadJson}`,
  },
};

export function getOrganizeLanguage(code) {
  return ORGANIZE_LANGUAGES[code] ?? ORGANIZE_LANGUAGES[DEFAULT_ORGANIZE_LANGUAGE];
}

export function buildOrganizeContextLabel(scope, destFolderTitle, language) {
  const lang = getOrganizeLanguage(language);
  const dest = destFolderTitle || (language === "es" ? "carpeta destino" : "destination folder");
  return scope === "all" ? lang.contextAll(dest) : lang.contextFolder(dest);
}

export function buildOrganizePrompt(bookmarks, contextLabel, language = DEFAULT_ORGANIZE_LANGUAGE) {
  const lang = getOrganizeLanguage(language);
  const payload = JSON.stringify(bookmarks.map(compactBookmarkEntry));
  return lang.buildPrompt(bookmarks, contextLabel, payload);
}

export function buildOrganizeContinuationPrompt(
  bookmarks,
  contextLabel,
  existingFolders,
  language = DEFAULT_ORGANIZE_LANGUAGE
) {
  const lang = getOrganizeLanguage(language);
  const payload = JSON.stringify(bookmarks.map(compactBookmarkEntry));
  return lang.buildContinuationPrompt(bookmarks, contextLabel, existingFolders, payload);
}

export function computeBatchSize(bookmarks) {
  if (bookmarks.length === 0) return MIN_BATCH_SIZE;
  const sample = bookmarks.slice(0, Math.min(bookmarks.length, 30));
  const avgSize =
    sample.reduce((sum, b) => sum + JSON.stringify(compactBookmarkEntry(b)).length, 0)
    / sample.length;
  return Math.max(
    MIN_BATCH_SIZE,
    Math.min(MAX_BATCH_SIZE, Math.floor(TARGET_BATCH_PAYLOAD_CHARS / Math.max(avgSize, 40)))
  );
}

export function splitIntoBatches(bookmarks, batchSize = computeBatchSize(bookmarks)) {
  const batches = [];
  for (let i = 0; i < bookmarks.length; i += batchSize) {
    batches.push(bookmarks.slice(i, i + batchSize));
  }
  return batches;
}

export function getBatchPlan(bookmarks) {
  const batchSize = computeBatchSize(bookmarks);
  const batchCount = splitIntoBatches(bookmarks, batchSize).length;
  return { batchSize, batchCount };
}

function cloneGroup(group) {
  return {
    name: group.name,
    bookmarkIds: [...(group.bookmarkIds ?? [])],
    subfolders: (group.subfolders ?? []).map(cloneGroup),
  };
}

function findGroupByName(groups, name) {
  const key = name.toLowerCase();
  return groups.find((g) => g.name.toLowerCase() === key);
}

function mergeGroupIntoList(groups, incoming) {
  const match = findGroupByName(groups, incoming.name);
  if (match) {
    match.bookmarkIds.push(...(incoming.bookmarkIds ?? []));
    for (const sub of incoming.subfolders ?? []) {
      if (!match.subfolders) match.subfolders = [];
      mergeGroupIntoList(match.subfolders, sub);
    }
    return;
  }
  groups.push(cloneGroup(incoming));
}

export function mergeRawProposals(base, addition) {
  const groups = (base.groups ?? []).map(cloneGroup);
  for (const group of addition.groups ?? []) {
    mergeGroupIntoList(groups, group);
  }
  return {
    summary: base.summary || addition.summary,
    groups,
  };
}

export function collectFolderNames(groups, names = []) {
  for (const group of groups ?? []) {
    names.push(group.name);
    collectFolderNames(group.subfolders, names);
  }
  return names;
}

export function collectBookmarks(tree, scope, folderId) {
  const treeMap = buildTreeMap(tree);
  const bookmarks = [];

  const addBookmark = (node) => {
    bookmarks.push({
      id: node.id,
      title: node.title || node.url || "(sin título)",
      url: node.url,
      breadcrumb: buildBreadcrumb(node.id, treeMap),
    });
  };

  if (scope === "all") {
    walkTree(tree, (node) => {
      if (node.url) addBookmark(node);
    });
  } else {
    const folder = treeMap.get(folderId);
    if (!folder) return [];
    walkTree(folder.children ?? [], (node) => {
      if (node.url) addBookmark(node);
    });
  }

  return bookmarks;
}

const THINK_OPEN = ["<", "think", ">"].join("");
const THINK_CLOSE = ["</", "think", ">"].join("");

function stripModelNoise(text) {
  let raw = String(text ?? "").trim();

  while (raw.includes(THINK_CLOSE)) {
    const endIdx = raw.indexOf(THINK_CLOSE);
    const startIdx = raw.lastIndexOf(THINK_OPEN, endIdx);
    if (startIdx >= 0) {
      raw = raw.slice(0, startIdx) + raw.slice(endIdx + THINK_CLOSE.length);
    } else {
      raw = raw.slice(endIdx + THINK_CLOSE.length);
    }
  }

  raw = raw.replace(/<thinking>[\s\S]*?<\/thinking>/gi, "");
  return raw.trim();
}

function tryParseJson(str) {
  try {
    return JSON.parse(str);
  } catch {
    try {
      return JSON.parse(str.replace(/,\s*([}\]])/g, "$1"));
    } catch {
      return null;
    }
  }
}

function extractJsonObject(text) {
  for (const candidate of [stripModelNoise(text), String(text ?? "").trim()]) {
    if (!candidate) continue;
    const parsed = extractJsonFromCleaned(candidate);
    if (parsed) return parsed;
  }
  return null;
}

function extractJsonFromCleaned(cleaned) {
  const fences = [...cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (const match of fences) {
    const parsed = tryParseJson(match[1].trim());
    if (parsed && typeof parsed === "object") return parsed;
  }

  const start = cleaned.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth++;
    if (ch === "}") {
      depth--;
      if (depth === 0) {
        const parsed = tryParseJson(cleaned.slice(start, i + 1));
        if (parsed && typeof parsed === "object") return parsed;
      }
    }
  }

  const end = cleaned.lastIndexOf("}");
  if (end > start) {
    return tryParseJson(cleaned.slice(start, end + 1));
  }
  return null;
}

export function parseOrganizeResponse(text) {
  const parsed = extractJsonObject(text);
  if (!parsed) {
    const cleaned = stripModelNoise(text);
    const truncated = cleaned.length > 200 && !cleaned.trimEnd().endsWith("}");
    const preview = cleaned.slice(0, 180).replace(/\s+/g, " ");
    throw new Error(
      truncated
        ? t("errors.organize.jsonTruncated")
        : t("errors.organize.invalidJson", {
          preview: preview ? t("errors.organize.invalidJsonPreview", { preview }) : "",
        })
    );
  }
  if (!Array.isArray(parsed.groups)) {
    throw new Error(t("errors.organize.missingGroups"));
  }

  return normalizeProposal(parsed, new Set(), DEFAULT_ORGANIZE_LANGUAGE);
}

const MAX_FOLDER_NAME_LENGTH = 48;

function splitMashedWords(text) {
  return text
    .replace(/([a-zà-öø-ÿ])([A-ZÀ-ÖØ-Þ])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-zà-öø-ÿ])/g, "$1 $2");
}

function simplifyFolderName(name, fallback = "Misc") {
  let s = String(name || fallback).trim();
  if (!s) return fallback;

  s = splitMashedWords(s);
  s = s.replace(/[&/\\|,:;–—-]+/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  if (!s) return fallback;

  if (s.length > MAX_FOLDER_NAME_LENGTH) {
    const words = s.split(" ").filter(Boolean);
    const trimmed = [];
    let length = 0;
    for (const word of words) {
      const next = length === 0 ? word.length : length + 1 + word.length;
      if (next > MAX_FOLDER_NAME_LENGTH) break;
      trimmed.push(word);
      length = next;
    }
    s = trimmed.length ? trimmed.join(" ") : s.slice(0, MAX_FOLDER_NAME_LENGTH).trim();
  }

  return s;
}

function normalizeProposal(parsed, validIds, language = DEFAULT_ORGANIZE_LANGUAGE) {
  const lang = getOrganizeLanguage(language);
  const assigned = new Set();
  const normalizedValidIds = validIds.size
    ? new Set([...validIds].map((id) => String(id)))
    : validIds;

  const normalizeGroup = (group) => {
    const bookmarkIds = (group.bookmarkIds ?? [])
      .map((id) => String(id).trim())
      .filter((id) => {
        if (!id) return false;
        if (normalizedValidIds.size && !normalizedValidIds.has(id)) return false;
        if (assigned.has(id)) return false;
        assigned.add(id);
        return true;
      });

    const subfolders = (group.subfolders ?? []).map(normalizeGroup).filter(
      (g) => g.bookmarkIds.length || g.subfolders.length
    );

    return {
      name: simplifyFolderName(group.name, lang.miscFolder),
      bookmarkIds,
      subfolders,
    };
  };

  const groups = parsed.groups.map(normalizeGroup).filter(
    (g) => g.bookmarkIds.length || g.subfolders.length
  );

  return {
    summary: String(parsed.summary || lang.defaultSummary).trim(),
    groups,
    assignedIds: assigned,
  };
}

export function validateProposal(proposal, bookmarks, language = DEFAULT_ORGANIZE_LANGUAGE) {
  const validIds = new Set(bookmarks.map((b) => String(b.id)));
  const normalized = normalizeProposal(
    { summary: proposal.summary, groups: proposal.groups },
    validIds,
    language
  );

  const missing = bookmarks.filter((b) => !normalized.assignedIds.has(String(b.id)));
  return { ...normalized, missing };
}

export function filterProposalToExistingIds(proposal, tree) {
  const existing = new Set();
  walkTree(tree, (node) => {
    if (node.url) existing.add(String(node.id));
  });

  const filterGroup = (group) => ({
    name: group.name,
    bookmarkIds: group.bookmarkIds.filter((id) => existing.has(String(id))),
    subfolders: (group.subfolders ?? []).map(filterGroup).filter(
      (g) => g.bookmarkIds.length || g.subfolders.length
    ),
  });

  return {
    ...proposal,
    groups: proposal.groups.map(filterGroup).filter(
      (g) => g.bookmarkIds.length || g.subfolders.length
    ),
  };
}

export function extractFoldersFromPartialContent(content) {
  if (!content) return [];
  const names = [];
  const re = /"name"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  let match;
  while ((match = re.exec(content)) !== null) {
    try {
      names.push(JSON.parse(`"${match[1]}"`));
    } catch {
      names.push(match[1]);
    }
  }
  return [...new Set(names)].slice(0, 16);
}

export function computeStreamRatio(streamState, numPredict) {
  if (!streamState) return 0;
  if (streamState.evalCount && numPredict) {
    return Math.min(0.98, streamState.evalCount / numPredict);
  }
  const chars = streamState.content?.length ?? 0;
  if (!chars) return 0;
  return Math.min(0.95, chars / (numPredict * 3.2));
}

function buildBatchProgress(base, streamState, numPredict) {
  const ratio = computeStreamRatio(streamState, numPredict);
  const content = streamState?.content ?? "";
  return {
    ...base,
    status: streamState?.done ? "done" : "running",
    stream: {
      ratio,
      chars: content.length,
      tokens: streamState?.evalCount ?? null,
      folders: extractFoldersFromPartialContent(content),
    },
  };
}

async function runOrganizeChat(baseUrl, model, messages, chatOpts, onStream, session, chatRunner) {
  const runner = chatRunner ?? ((...args) => chatStream(...args));
  const stream = runner(baseUrl, model, messages, chatOpts, onStream);
  session.currentCancel = stream.cancel;
  try {
    return await stream.promise;
  } finally {
    if (session.currentCancel === stream.cancel) {
      session.currentCancel = null;
    }
  }
}

function createOrganizeSession() {
  const session = {
    currentCancel: null,
    cancelled: false,
    cancel() {
      if (this.cancelled) return;
      this.cancelled = true;
      this.currentCancel?.();
      cancelOrganizeStream();
    },
  };
  return session;
}

function assertNotCancelled(session) {
  if (session?.cancelled) {
    throw new OrganizeCancelledError();
  }
}

export function countProposalItems(proposal) {
  let folders = 0;
  let bookmarks = 0;

  const walk = (groups) => {
    for (const g of groups) {
      folders++;
      bookmarks += g.bookmarkIds.length;
      walk(g.subfolders ?? []);
    }
  };
  walk(proposal.groups);
  return { folders, bookmarks };
}

export async function requestOrganizeBatch(
  baseUrl,
  model,
  bookmarks,
  contextLabel,
  language = DEFAULT_ORGANIZE_LANGUAGE,
  { continuation = false, existingFolders = [], onStream, session, chatRunner } = {}
) {
  assertNotCancelled(session);
  const lang = getOrganizeLanguage(language);
  const prompt = continuation
    ? buildOrganizeContinuationPrompt(bookmarks, contextLabel, existingFolders, language)
    : buildOrganizePrompt(bookmarks, contextLabel, language);
  const chatOpts = continuation ? CONTINUATION_CHAT_OPTS : ORGANIZE_CHAT_OPTS;
  const messages = [
    { role: "system", content: lang.system },
    { role: "user", content: prompt },
  ];

  let content = await runOrganizeChat(
    baseUrl,
    model,
    messages,
    chatOpts,
    onStream,
    session,
    chatRunner
  );

  try {
    assertNotCancelled(session);
    const parsed = parseOrganizeResponse(content);
    const validIds = new Set(bookmarks.map((b) => String(b.id)));
    return normalizeProposal(parsed, validIds, language);
  } catch (firstError) {
    if (session?.cancelled) {
      throw new OrganizeCancelledError();
    }
    if (firstError?.name === "OrganizeCancelledError") {
      throw firstError;
    }
    assertNotCancelled(session);
    content = await runOrganizeChat(
      baseUrl,
      model,
      [
        { role: "system", content: lang.retrySystem },
        { role: "user", content: `${prompt}\n\n${lang.retrySuffix}` },
      ],
      chatOpts,
      onStream,
      session,
      chatRunner
    );
    assertNotCancelled(session);
    const parsed = parseOrganizeResponse(content);
    const validIds = new Set(bookmarks.map((b) => String(b.id)));
    return normalizeProposal(parsed, validIds, language);
  }
}

export function requestOrganizeProposal(
  baseUrl,
  model,
  bookmarks,
  contextLabel,
  language = DEFAULT_ORGANIZE_LANGUAGE,
  { onProgress, chatRunner } = {}
) {
  const session = createOrganizeSession();

  const promise = (async () => {
    try {
    const batches = splitIntoBatches(bookmarks);
    const batchSize = computeBatchSize(bookmarks);

    const makeStreamHandler = (base, chatOpts) => (streamState) => {
      onProgress?.(buildBatchProgress(base, streamState, chatOpts.numPredict));
    };

    if (batches.length === 1) {
      const base = {
        current: 1,
        total: 1,
        batchSize,
        bookmarkCount: bookmarks.length,
        batchBookmarkCount: bookmarks.length,
        status: "running",
      };
      onProgress?.(base);

      const batchResult = await requestOrganizeBatch(
        baseUrl,
        model,
        bookmarks,
        contextLabel,
        language,
        { onStream: makeStreamHandler(base, ORGANIZE_CHAT_OPTS), session, chatRunner }
      );

      onProgress?.({
        ...base,
        status: "finalizing",
        stream: { ratio: 1, chars: 0, tokens: null, folders: [] },
      });
      return validateProposal(batchResult, bookmarks, language);
    }

    let merged = null;
    let existingFolders = [];

    for (let i = 0; i < batches.length; i++) {
      assertNotCancelled(session);
      const batch = batches[i];
      const chatOpts = i > 0 ? CONTINUATION_CHAT_OPTS : ORGANIZE_CHAT_OPTS;
      const base = {
        current: i + 1,
        total: batches.length,
        batchSize,
        bookmarkCount: bookmarks.length,
        batchBookmarkCount: batch.length,
        status: "running",
      };
      onProgress?.(base);

      const batchProposal = await requestOrganizeBatch(
        baseUrl,
        model,
        batch,
        contextLabel,
        language,
        {
          continuation: i > 0,
          existingFolders,
          onStream: makeStreamHandler(base, chatOpts),
          session,
          chatRunner,
        }
      );

      onProgress?.({
        ...base,
        status: "done",
        stream: { ratio: 1, chars: 0, tokens: null, folders: [] },
      });

      merged = merged
        ? mergeRawProposals(merged, batchProposal)
        : { summary: batchProposal.summary, groups: batchProposal.groups };

      existingFolders = collectFolderNames(merged.groups);
    }

    onProgress?.({
      current: batches.length,
      total: batches.length,
      batchSize,
      bookmarkCount: bookmarks.length,
      status: "finalizing",
      stream: { ratio: 1, chars: 0, tokens: null, folders: [] },
    });

    return validateProposal(merged, bookmarks, language);
    } catch (err) {
      if (session.cancelled && !isOrganizeCancelled(err)) {
        throw new OrganizeCancelledError();
      }
      throw err;
    }
  })();

  return {
    promise,
    cancel: () => session.cancel(),
  };
}

export function normalizeFolderName(name) {
  return String(name ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ");
}

export function namesAreSimilar(a, b) {
  const na = normalizeFolderName(a);
  const nb = normalizeFolderName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;

  const ta = na.split(" ").filter(Boolean);
  const tb = nb.split(" ").filter(Boolean);
  const [shorter, longer] = ta.length <= tb.length ? [ta, tb] : [tb, ta];

  if (shorter.length > 0 && shorter.every((token) => longer.includes(token))) {
    if (shorter.length >= 2) return true;
    if (shorter.length === 1 && shorter[0].length >= 5) return true;
  }

  if (ta.length === 1 && tb.length === 1) {
    const [one, two] = ta[0].length <= tb[0].length ? [ta[0], tb[0]] : [tb[0], ta[0]];
    if (one.length >= 4 && two.includes(one)) return true;
  }

  return false;
}

function buildFolderIndex(tree) {
  const entries = [];
  walkTree(tree, (node) => {
    if (!isFolder(node) || node.id === "0") return;
    entries.push({
      id: String(node.id),
      title: node.title || "",
      parentId: String(node.parentId ?? ""),
      normalized: normalizeFolderName(node.title || ""),
    });
  });
  return entries;
}

function scoreFolderMatch(proposedName, folder, parentId) {
  const parent = String(parentId);
  let score = 0;
  if (folder.parentId === parent) score += 100;
  if (folder.normalized === normalizeFolderName(proposedName)) score += 50;
  else if (namesAreSimilar(folder.title, proposedName)) score += 30;
  else return -1;
  return score;
}

function resolveExistingFolderId(proposedName, parentId, folderIndex, sessionMap) {
  const sessionKey = `${parentId}::${normalizeFolderName(proposedName)}`;
  if (sessionMap.has(sessionKey)) {
    return { id: sessionMap.get(sessionKey), reused: true };
  }

  const best = folderIndex
    .map((folder) => ({ folder, score: scoreFolderMatch(proposedName, folder, parentId) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score)[0];

  if (best) {
    sessionMap.set(sessionKey, best.folder.id);
    return { id: best.folder.id, reused: true };
  }

  return { id: null, reused: false };
}

export async function applyOrganizeProposal(proposal, destinationFolderId, selectedIndexes, deps) {
  const { create, move, tree = [] } = deps;
  const groups = proposal.groups.filter((_, i) => selectedIndexes.has(i));
  const folderIndex = buildFolderIndex(tree);
  const sessionMap = new Map();
  const movedIds = new Set();
  let moved = 0;
  let created = 0;
  let reused = 0;
  let skipped = 0;

  const ensureFolder = async (group, parentId) => {
    const existing = resolveExistingFolderId(group.name, parentId, folderIndex, sessionMap);
    if (existing.id) {
      if (existing.reused) reused++;
      return existing.id;
    }

    const folder = await create({ parentId, title: group.name });
    const entry = {
      id: String(folder.id),
      title: group.name,
      parentId: String(parentId),
      normalized: normalizeFolderName(group.name),
    };
    folderIndex.push(entry);
    sessionMap.set(`${parentId}::${entry.normalized}`, entry.id);
    created++;
    return entry.id;
  };

  const applyGroup = async (group, parentId) => {
    const folderId = await ensureFolder(group, parentId);

    for (const rawId of group.bookmarkIds) {
      const id = String(rawId);
      if (movedIds.has(id)) {
        skipped++;
        continue;
      }

      try {
        await move(id, { parentId: folderId });
        movedIds.add(id);
        moved++;
      } catch (err) {
        if (/can't find bookmark/i.test(err.message)) {
          skipped++;
          continue;
        }
        throw err;
      }
    }

    for (const sub of group.subfolders ?? []) {
      await applyGroup(sub, folderId);
    }
  };

  for (const group of groups) {
    await applyGroup(group, String(destinationFolderId));
  }

  return { moved, created, reused, skipped };
}

export function flattenGroupsForPreview(groups, depth = 0, path = []) {
  const rows = [];
  for (const group of groups) {
    const currentPath = [...path, group.name];
    rows.push({
      type: "folder",
      name: group.name,
      depth,
      path: currentPath,
      bookmarkCount: group.bookmarkIds.length,
    });
    for (const id of group.bookmarkIds) {
      rows.push({ type: "bookmark", id, depth: depth + 1, path: currentPath });
    }
    rows.push(...flattenGroupsForPreview(group.subfolders ?? [], depth + 1, currentPath));
  }
  return rows;
}

export function getFolderOptions(tree) {
  const options = [];
  walkTree(tree, (node) => {
    if (!isFolder(node) || node.id === "0") return;
    options.push({
      id: node.id,
      title: node.title || "(sin título)",
      depth: getDepth(node.id, tree),
    });
  });
  return options;
}

function getDepth(id, tree) {
  const treeMap = buildTreeMap(tree);
  let depth = 0;
  let current = treeMap.get(id);
  while (current?.parentId) {
    depth++;
    current = treeMap.get(current.parentId);
  }
  return depth;
}
