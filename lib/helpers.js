const { Range } = require("lumine");

// Small utilities over the messages the hub hands across. Everything here is a
// pure function of one message or one string; anything needing to know what the
// hub knows goes through the handle instead.

// Explicit paths win. Buffer-only reports follow the document through renames.
function getMessageFile({ location }) {
  return location.file ?? location.buffer?.getPath?.() ?? undefined;
}

function messageSubject(message) {
  return getMessageFile(message) ?? "untitled";
}

// Project the public diagnostic fields before encoding. A live buffer, marker
// getter or provider extension can lead back to the editor or the message.
function messageDetails(message, description) {
  const { location, reference, solutions } = message;
  return {
    severity: message.severity,
    linterName: message.linterName,
    source: message.source,
    code: message.code,
    excerpt: message.excerpt,
    description: description ?? undefined,
    url: message.url,
    icon: message.icon,
    tags: message.tags,
    location: { file: getMessageFile(message), position: location.position, cell: location.cell },
    reference: reference && { file: reference.file, position: reference.position },
    relatedInformation: message.relatedInformation?.map(({ message, location, uri }) => ({
      message,
      location: location && { file: location.file, position: location.position },
      uri,
    })),
    solutions: Array.isArray(solutions)
      ? solutions.map(({ title, position, currentText, replaceWith }) => ({
          title,
          position,
          currentText,
          replaceWith,
        }))
      : undefined,
  };
}

// A message excerpt rendered to HTML, keyed by the excerpt itself.
//
// `lumine.tools.markdown.render` builds a MarkdownIt instance, installs its
// plugins, runs the front-matter parser and sanitizes the result on every call
// — far more than a one-line diagnostic is worth, and the panel asks for it once
// per row per render. Keyed by the string rather than by the message because a
// fresh lint run produces new message objects for the same text, and because one
// excerpt is usually reported many times over.
const RENDERED_EXCERPT_LIMIT = 2000;
const renderedExcerpts = new Map();

function renderExcerpt(excerpt) {
  const key = typeof excerpt === "string" ? excerpt : String(excerpt ?? "");
  if (renderedExcerpts.has(key)) {
    // Re-inserted so the entries in use are the last to be evicted.
    const cached = renderedExcerpts.get(key);
    renderedExcerpts.delete(key);
    renderedExcerpts.set(key, cached);
    return cached;
  }
  const html = lumine.tools.markdown.render(key);
  // An excerpt names an identifier or a path often enough that the set of them
  // is not bounded on its own. A Map iterates in insertion order, so the first
  // key is the least recently used one.
  if (renderedExcerpts.size >= RENDERED_EXCERPT_LIMIT) {
    renderedExcerpts.delete(renderedExcerpts.keys().next().value);
  }
  renderedExcerpts.set(key, html);
  return html;
}

function relatedFileTarget({ location }) {
  if (!location?.file) return null;
  const { row, column } = Range.fromObject(location.position).start;
  const { file } = location;
  const position = `${row + 1}:${column + 1}`;
  return { file, row, column, position, label: `${file}:${position}` };
}

// The IDE bridge keeps a plain-text copy of metadata for clipboard and older
// consumers. Show other provider-supplied descriptions even when metadata exists.
function supplementaryDescription(message, description) {
  if (!description) return null;
  const sourceAndCode = [message.source, message.code]
    .filter((part) => part != null && part !== "")
    .join(": ");
  const related = (message.relatedInformation ?? [])
    .map((item) => `${relatedFileTarget(item)?.label ?? item.uri}: ${item.message}`)
    .join("\n");
  const fallback = [sourceAndCode, related].filter(Boolean).join("\n\n");
  return description === fallback ? null : description;
}

module.exports = {
  getMessageFile,
  messageDetails,
  messageSubject,
  renderExcerpt,
  relatedFileTarget,
  supplementaryDescription,
};
