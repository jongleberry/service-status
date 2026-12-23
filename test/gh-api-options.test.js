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
