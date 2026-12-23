import { describe, expect, it } from "vitest";
import { classify } from "../plugins/service-status/hooks/lib/classify.js";

const quoted = '{"body":"The page returns HTTP 500"}';
const jsonError = '{"message":"Server Error"}gh: Server Error (HTTP 502)';
const post = 'Post "https://api.github.com/graphql"';
const rest = "gh api repos/o/r/issues --paginate --jq '.[].title'";

describe("blocker phrases quoted before gh's final error", () => {
  it.each(["localhost", "HTTP 429", "gh auth login", "404 Not Found"])(
    "flags a 502 after a page that quotes %j",
    (phrase) => {
      const output = `{"body":"see ${phrase}"}${jsonError}`;
      for (const command of ["gh api graphql --paginate", "gh api --paginate graphql"]) {
        expect(classify(command, output)).toMatchObject({
          outage: true,
          evidence: "gh: Server Error (HTTP 502)",
        });
      }
    },
  );

  it.each([
    ["sandbox", `Operation not permitted\n${jsonError}`],
    ["proxy-refusal", `Received HTTP code 403 from proxy\n${jsonError}`],
    ["local-daemon", `${quoted}Post "http://localhost:8080/graphql": connection reset by peer`],
    ["rate-limit", `${quoted}${post}: 429 Too Many Requests`],
    ["local-daemon", '{"body":"localhost returns HTTP 500"}'],
  ])("stays quiet for %s: %j", (reason, output) => {
    expect(classify("gh api graphql --paginate", output)).toEqual({ outage: false, reason });
  });
});

describe("a final gh error that is not an outage", () => {
  it.each(["gh api graphql --paginate", "gh api --paginate graphql"])(
    "keeps the blockers of the whole output for %s",
    (command) => {
      const output = `{"body":"localhost returns HTTP 500"}${post}: x509: certificate has expired`;
      expect(classify(command, `Exit code 1\n${output}`)).toEqual({
        outage: false,
        reason: "local-daemon",
      });
    },
  );
});

describe("connections closed without a reply", () => {
  it.each(["EOF", "unexpected EOF"])("flags a request that ends in %s", (eof) => {
    expect(classify("gh api graphql --paginate", `${quoted}${post}: ${eof}`)).toEqual({
      outage: true,
      signal: "conn-eof",
      evidence: `${post}: ${eof}`,
    });
  });

  it.each([
    ["gh api user --input body.json", "unexpected EOF"],
    ["docker build .", "failed to parse Dockerfile: EOF"],
    ["docker pull localhost:5000/app", 'Get "http://localhost:5000/v2/": EOF'],
  ])("ignores another EOF from %s", (command, output) => {
    expect(classify(command, output)).toMatchObject({ outage: false });
  });
});

describe("gh api errors that need a failed command", () => {
  const cases = [
    ["gh api graphql --paginate", `${quoted}no healthy upstreamgh: HTTP 503`],
    [rest, `The page returns HTTP 500\n${jsonError}`],
    [rest, "The page returns HTTP 500\ngh: Server Error (HTTP 502)"],
    ["gh api --jq .data.body graphql", "See localhost, HTTP 500\ngh: HTTP 502"],
  ];

  it.each(cases)("flags a failed %s: %j", (command, output) => {
    expect(classify(command, `Exit code 1\n${output}\n`)).toMatchObject({
      outage: true,
      evidence: expect.stringMatching(/^gh: /),
    });
  });

  it.each(cases)("ignores the same text from a successful %s: %j", (command, output) => {
    expect(classify(command, `${output}\n`)).toMatchObject({ outage: false });
  });

  it.each([
    "The page returns HTTP 500\ngh: Not Found (HTTP 404)",
    "We saw gh: HTTP 502\njq: error: cannot iterate over null",
  ])("ignores a failed call whose last line is another error: %j", (output) => {
    expect(classify(rest, `Exit code 1\n${output}`)).toMatchObject({ outage: false });
  });
});
