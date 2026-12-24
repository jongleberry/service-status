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
// with a line that looks like gh's error. Matched with lines joined, heredoc bodies
// removed, quoted values blanked and the ends trimmed: a `\s*` before `$` would
// backtrack over long space runs.
const GH_GRAPHQL_OPTIONS_LAST =
  /(?:^|[\s;&|(])(gh\s+api\s+graphql(?=\s+-)(?:>&\d|[^;&|\n])*)(?:\|\s*(?:head|tail)\b[^;&|\n]*)*;?$/;
const QUOTED_VALUE = /"(?:\\[\s\S]|[^"\\])*"|'[^']*'/g;
// `--jq` and `--template` print strings raw, so quoted text can end the output.
const RAW_TEXT_OPTION = /\s(?:-i?[qt]|--(?:jq|template)\b)/;
// Stdout sent to a file or dropped: not `2>`, `>&2` or `--silent=false`.
const NO_REPLY = /(?<!\s[02-9]|>)>(?!&\d)|\s--silent\b(?!=false)/;
const HEREDOC = /(?<!<)<<(-?)[ \t]*(["']?)\\?([^\s;&|<>()"'\\]+)\2/g;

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

// Drops heredoc bodies and terminators. A heredoc that never ends may be other
// text that contains `<<`, so the command is then left as it is.
function withoutHeredocs(command) {
  const kept = [];
  let open = [];
  for (const line of command.split("\n")) {
    if (open.length > 0) {
      const [, dash, , word] = open[0];
      if ((dash ? line.replace(/^\t+/, "") : line) === word) open.shift();
    } else {
      kept.push(line);
      open = [...line.matchAll(HEREDOC)];
    }
  }
  return open.length > 0 ? command : kept.join("\n");
}

function printsGraphqlJson(command) {
  const shell = withoutHeredocs(command.replace(/\\\n/g, " "));
  const match = GH_GRAPHQL_OPTIONS_LAST.exec(shell.replace(QUOTED_VALUE, "''").trim());
  return match !== null && !RAW_TEXT_OPTION.test(match[1]) && !NO_REPLY.test(match[0]);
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
