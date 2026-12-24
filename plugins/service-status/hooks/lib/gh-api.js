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
const GH_API_FINAL_ERROR =
  /(?:^|[}\]]|<\/\w+>)(gh: (?:HTTP 5\d\d|.+ \(HTTP 5\d\d\))|(?:Get|Post|Put|Patch|Delete|Head) "https?:\/\/[^\s"]+": .+)$/;

// Such a call as the last command, or piped only to `head` or `tail`, prints JSON.
// Newlines inside JSON strings are escaped, so quoted text cannot end the output
// with a line that looks like gh's error. Matched on `unquoted` text with the ends
// trimmed: a `\s*` before `$` would backtrack over long space runs.
const GH_GRAPHQL_OPTIONS_LAST =
  /(?:^|[\s;&|(])(gh\s+api\s+graphql(?=\s+-)(?:>&\d|[^;&|\n])*)(?:\|\s*(?:head|tail)\b[^;&|\n]*)*;?$/;
// `--jq` and `--template` print strings raw, so quoted text can end the output.
const RAW_TEXT_OPTION = /\s(?:-i?[qt]|--(?:jq|template)\b)/;
const SILENT_OPTION = /\s--silent\b(?!=false)/;
// Stdout sent to a file: not `2>` or `>&2`.
const STDOUT_TO_FILE = /(?<!\s(?!1>)\d+|>)>(?!&\d)/;

// A quoted value, an escaped character, a heredoc operator or a line end.
const SHELL_TOKEN =
  /"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|(?<!<)<<(-?)[ \t]*(["']?)\\?([^\s;&|<>()"'\\]+)\2|\n/g;

// A plain-text error body can end right before gh's error, with no newline.
const GH_API_PLAIN_TEXT_ERROR = /(gh: HTTP 5\d\d)$/;

// Claude Code's prefix for a command that failed.
const EXIT_CODE = /^Exit code \d+\n/;

export function isGhApiReader(command) {
  return GH_API_READERS.test(command);
}

// Trimmed here, not in the pattern, where it would backtrack over long space runs.
function lastLine(text) {
  const end = text.trimEnd().replace(/\]$/, "").trimEnd();
  return end.slice(end.lastIndexOf("\n") + 1);
}

export function withoutExitCode(output) {
  return output.replace(EXIT_CODE, "");
}

// Where the heredocs opened on the line before `start` end, or -1 if one never does.
function heredocsEnd(command, start, heredocs) {
  let at = start;
  for (const { tabs, word } of heredocs) {
    let line;
    do {
      if (at >= command.length) return -1;
      const end = command.indexOf("\n", at);
      line = command.slice(at, end === -1 ? undefined : end);
      at = end === -1 ? command.length : end + 1;
    } while ((tabs ? line.replace(/^\t+/, "") : line) !== word);
  }
  return at;
}

// The command with continued lines joined, quoted values and escaped characters
// blanked, and heredoc bodies removed. After a heredoc that never ends, which may be
// other syntax such as `1<<n`, the rest is kept.
function unquoted(command) {
  const tokens = new RegExp(SHELL_TOKEN);
  let text = "";
  let at = 0;
  let heredocs = [];
  let ended = true;
  for (let token = tokens.exec(command); token; token = tokens.exec(command)) {
    const [value, dash, , word] = token;
    text += command.slice(at, token.index);
    if (word) {
      heredocs.push({ tabs: dash !== "", word });
      text += "<<''";
    } else if (value === "\n") {
      const end = ended ? heredocsEnd(command, tokens.lastIndex, heredocs) : -1;
      ended = end !== -1;
      if (ended) tokens.lastIndex = end;
      heredocs = [];
      text += "\n";
    } else {
      text += value === "\\\n" ? " " : "''";
    }
    at = tokens.lastIndex;
  }
  return text + command.slice(at);
}

function printsGraphqlJson(command) {
  const match = GH_GRAPHQL_OPTIONS_LAST.exec(unquoted(command).trim());
  if (!match) return false;
  const [pipeline, call] = match;
  return !RAW_TEXT_OPTION.test(call) && !SILENT_OPTION.test(call) && !STDOUT_TO_FILE.test(pipeline);
}

// The error gh printed after a response body, or undefined. Text people wrote can
// end by quoting such an error, so an error after other text counts only when the
// command is known to have failed, or when it prints JSON, which cannot end that way.
export function ghApiError(command, output) {
  if (!isGhApiReader(command) && !GH_API_OPTIONS_FIRST.test(command)) return undefined;
  const text = withoutExitCode(output);
  const failed = EXIT_CODE.test(output);
  const last = lastLine(text);
  const match =
    GH_API_FAILURE.exec(text) ??
    (failed || printsGraphqlJson(command) ? GH_API_FINAL_ERROR.exec(last) : null) ??
    (failed ? GH_API_PLAIN_TEXT_ERROR.exec(last) : null);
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
