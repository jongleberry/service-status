import { describe, expect, it } from "vitest";
import { classify } from "../plugins/service-status/hooks/lib/classify.js";

describe("gh api options before the graphql endpoint", () => {
  const quoted = '{"body":"The page returns HTTP 500"}';

  it.each([
    "gh api --paginate graphql -f query='{ viewer { login } }'",
    "gh api --paginate=true --slurp -i graphql",
    "gh api -X POST --hostname github.com graphql",
    "gh api -XPOST --method=POST --cache 60s graphql",
    "gh api -H 'Accept: application/json' --jq '.data | .body' graphql",
    "gh api -f query='\n  query { viewer { login } }\n' -F number=1 graphql",
    'gh api --template="{{.data}}; done" graphql',
    "gh api --paginate \\\n  graphql",
  ])("ignores quoted errors for %j", (command) => {
    expect(classify(command, quoted)).toEqual({ outage: false, reason: "quoted-content" });
  });

  it("ignores quoted errors across paginated pages", () => {
    const pages = `${quoted}${quoted}\n${quoted}\n`;
    expect(classify("gh api --paginate graphql", pages)).toMatchObject({ outage: false });
  });

  // Shapes recorded from gh 2.108.0 against a fake API, trimmed.
  const trace =
    '* Request to https://api.github.com/graphql\n< HTTP/1.1 502 Bad Gateway\n\n{\n  "message": "Server Error"\n}\n\n';
  const html =
    "<html><head><title>502 Bad Gateway</title></head>\n<body>Bad Gateway</body></html>\n";
  const jsonError = '{"message":"Server Error"}gh: Server Error (HTTP 502)\n';

  it.each([
    ["--verbose", `${trace}* Request took 4ms\ngh: Server Error (HTTP 502)\n`],
    ["--paginate --jq .data.body", `The page returns HTTP 500\n${jsonError}`],
    [
      "--paginate --jq .data.body",
      "The page returns HTTP 500\ninvalid character '<' looking for beginning of value\n",
    ],
    ["--paginate", `${quoted}${html}gh: HTTP 502\n`],
    ["--paginate", `${quoted}${jsonError}`],
    [
      "-i --paginate",
      `HTTP/2.0 200 OK\n\n${quoted}\nHTTP/2.0 502 Bad Gateway\n\n${html}gh: HTTP 502\n`,
    ],
    ["--paginate --slurp", `[${quoted},${html}gh: HTTP 502\n]`],
    [
      "--paginate",
      `${quoted}Post "https://api.github.com/graphql": read: connection reset by peer`,
    ],
  ])("still flags a failed %s call: %j", (flags, output) => {
    expect(classify(`gh api ${flags} graphql`, `Exit code 1\n${output}`)).toMatchObject({
      outage: true,
    });
  });

  it("still flags a later-page failure whose error line was discarded", () => {
    const output = `${quoted}{"message":"Server Error"}`;
    expect(classify("gh api --paginate graphql 2>/dev/null", output)).toMatchObject({
      outage: true,
    });
    expect(classify("gh api --paginate graphql 2>&1", quoted)).toMatchObject({ outage: false });
  });

  it("does not take graphql from a later command", () => {
    expect(classify("gh api user; echo graphql", quoted)).toMatchObject({ outage: true });
  });
});

describe("gh api options after the graphql endpoint", () => {
  const quoted = '{"body":"The page returns HTTP 500"}';
  const html =
    "<html><head><title>502 Bad Gateway</title></head>\n<body>Bad Gateway</body></html>\n";
  const jsonError = '{"message":"Server Error"}gh: Server Error (HTTP 502)\n';
  const dropped = 'Post "https://api.github.com/graphql": read: connection reset by peer';

  // Shapes recorded from gh 2.108.0 against a fake API, trimmed.
  it.each([
    [
      "--verbose",
      `* Request to https://api.github.com/graphql\n< HTTP/1.1 502 Bad Gateway\n\n{\n  "message": "Server Error"\n}\n\n* Request took 4ms\ngh: Server Error (HTTP 502)\n`,
      "gh: Server Error (HTTP 502)",
    ],
    ["--paginate", `${quoted}${html}gh: HTTP 502\n`, "gh: HTTP 502"],
    ["--paginate", `${quoted}${html.trim()}gh: HTTP 502\n`, "gh: HTTP 502"],
    [
      "--paginate --jq .data.body",
      `The page returns HTTP 500\n${jsonError}`,
      "gh: Server Error (HTTP 502)",
    ],
    [
      "-f query='{ a | b }' \\\n  --include --paginate",
      `HTTP/2.0 200 OK\n\n${quoted}\nHTTP/2.0 502 Bad Gateway\n\n${html}gh: HTTP 502\n`,
      "gh: HTTP 502",
    ],
    ["--paginate --slurp", `[${quoted},${html}gh: HTTP 502\n]`, "gh: HTTP 502"],
    ["--paginate", `${quoted}${dropped}`, dropped],
  ])("flags a failed %s call: %j", (flags, output, evidence) => {
    expect(classify(`gh api graphql ${flags}`, `Exit code 1\n${output}`)).toMatchObject({
      outage: true,
      evidence,
    });
  });

  it("classifies an error line with a long run of spaces without stalling", () => {
    const output = `The page returns HTTP 500\n${dropped}${" ".repeat(19_000)}x`;
    expect(classify("gh api graphql --jq .data.body", `Exit code 1\n${output}`)).toMatchObject({
      outage: true,
    });
  });

  it.each([
    ["--paginate", `${quoted}${quoted}\n`],
    ["--verbose", `< HTTP/2.0 200 OK\n\n${quoted}\n\n* Request took 4ms\n`],
    ["--jq .data.body", "The page returns HTTP 500\n"],
    ["--jq .data.body", "It failed with:\n> gh: Server Error (HTTP 502)\n"],
    ["--jq .data.body", "```\ngh: Server Error (HTTP 502)\n```\n"],
    ["--jq .data.body", "We saw gh: Server Error (HTTP 502)\n"],
    ["--jq .data", '{"body":"gh: Server Error (HTTP 502)"}\n'],
  ])("ignores errors quoted in a successful %s reply: %j", (flags, output) => {
    expect(classify(`gh api graphql ${flags}`, output)).toEqual({
      outage: false,
      reason: "quoted-content",
    });
  });
});
