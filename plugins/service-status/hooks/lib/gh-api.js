// Tell a `gh api` reply that quotes errors from a failed `gh api` call.

// `gh api` options before `graphql`: values may be quoted, lines may continue.
const GAP = String.raw`(?:\s|\\\n)`;
const VALUE = String.raw`(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\.|[^\s;&|"'\\])+`;
const GH_API_OPTION = String.raw`(?:-[FHfqXpt]${GAP}*${VALUE}|--(?:field|raw-field|header|hostname|input|jq|method|preview|template|cache)(?:=|${GAP}+)${VALUE}|(?:-i|--(?:include|paginate|silent|slurp|verbose|allow-escape-sequences))(?:=(?:true|false))?)`;
const GH_API_OPTIONS_FIRST = new RegExp(
  String.raw`(?:^|[\s;&|(])gh\s+api(?:${GAP}+${GH_API_OPTION})+${GAP}+graphql(?=$|[\s;&|)])`,
);

const GH_API_READERS =
  /(?:^|[\s;&|(])(?:gh\s+api\s+graphql|gh\s+api\b[^;&|\n]*?\/(?:issues|pulls|comments|contents|commits|compare|readme)\b[^;&|\n]*)(?=$|[\s;&|)])/;

// gh api can print the response body without a newline before its diagnostic.
// Require a complete-looking JSON or HTML body and a final, unquoted gh error.
const GH_API_FAILURE =
  /^\s*(?:\{.*\}|\[.*\]|<.*<\/[a-zA-Z0-9]+>)\s*(gh: (?:HTTP 5\d\d|[^\r\n]+ \(HTTP 5\d\d\)))\s*$/s;

// Options after the endpoint (`--verbose`, `--paginate`, `--jq`, `--include`,
// `--slurp`) can put any text before gh's error, so only the end is checked: a gh
// or connection error on its own line or right after a body. `--slurp` adds a `]`.
const GH_GRAPHQL_OPTIONS_LAST = /(?:^|[\s;&|(])gh\s+api\s+graphql(?:\s|\\\n)+-/;
const GH_API_FINAL_ERROR =
  /(?:^|[}\]]|<\/\w+>)(gh: (?:HTTP 5\d\d|.+ \(HTTP 5\d\d\))|(?:Get|Post) "https?:\/\/[^\s"]+": .+)$/;

export function isGhApiReader(command) {
  return GH_API_READERS.test(command);
}

// Trimmed here, not in the pattern, where it would backtrack over long space runs.
function lastLine(text) {
  const end = text.trimEnd().replace(/\]$/, "").trimEnd();
  return end.slice(end.lastIndexOf("\n") + 1);
}

// The error gh printed after a response body, or undefined.
export function ghApiError(command, text) {
  const match =
    GH_API_FAILURE.exec(text) ??
    (GH_GRAPHQL_OPTIONS_LAST.test(command) ? GH_API_FINAL_ERROR.exec(lastLine(text)) : null);
  return match?.[1];
}

export function isGhGraphqlJsonReply(command, text) {
  return GH_API_OPTIONS_FIRST.test(command) && isJsonReply(command, text);
}

// Only JSON documents (one per page). gh's failures take many shapes, but all add
// other text, unless the command sends stderr elsewhere.
function isJsonReply(command, text) {
  if (/2>(?!&1)/.test(command)) return false;
  try {
    JSON.parse(`[${text.replace(/\}\s*\{/g, "},{")}]`);
    return true;
  } catch {
    return false;
  }
}
