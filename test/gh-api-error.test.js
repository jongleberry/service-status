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

  it.each(["Put", "Patch", "Delete", "Head"])("flags a %s request that ends in EOF", (method) => {
    const error = `${method} "https://api.github.com/repos/o/r/contents/f": EOF`;
    const command = `gh api repos/o/r/contents/f --method ${method.toUpperCase()}`;
    expect(classify(command, `Exit code 1\n${error}`)).toEqual({
      outage: true,
      signal: "conn-eof",
      evidence: error,
    });
    expect(classify(command, `Exit code 1\n${quoted}${error}`)).toMatchObject({ outage: true });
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

describe("gh api graphql with trailing options and no exit code", () => {
  const errors = ["gh: Server Error (HTTP 502)", `${post}: EOF`];
  const query = `-f query='query { a | b; c }'`;

  // `--jq` and `--template` print text raw, and so can a later command.
  it.each([
    "gh api graphql --jq .data.body",
    `gh api graphql ${query} -q .data.body`,
    `gh api graphql ${query} -iq.data.body`,
    "gh api graphql --paginate --template '{{.data.body}}'",
    "gh api graphql --paginate -t '{{.data.body}}'",
    "gh api graphql --paginate | jq -r .data.body",
    "gh api graphql --paginate > reply.json; cat notes.md",
    "gh api graphql --paginate > reply.json\ncat notes.md",
    "gh api graphql --paginate -F query=@- <<EOF\nquery { a }\nEOF\ncat notes.md",
    "gh api graphql -F query=@- <<EOF \\\n  --jq .data.body\nquery { a }\nEOF",
    "gh api graphql --paginate -F query=@- <<EOF\nquery { a }\ncat notes.md",
    "gh api graphql -f query='{ a(b: \"<<EOF\") }'\ncat <<'EOF'\nnote\nEOF",
    "gh api graphql -F n=$((1<<n))\ncat notes.md\ncat <<EOF\nnote\nEOF",
  ])("ignores a quoted error that ends the output of %s", (command) => {
    for (const error of errors) {
      for (const text of ["We saw this:", "See localhost, HTTP 500:"]) {
        expect(classify(command, `${text}\n${error}\n`)).toMatchObject({ outage: false });
      }
    }
  });

  // Codex sends no exit code, and a pipe hides it.
  it.each([
    "gh api graphql --paginate",
    `gh api graphql ${query} --paginate 2>&1 | tail -5`,
    `gh api graphql \\\n  ${query} \\\n  --paginate`,
    'gh api graphql -f query="query { a(b: \\"c\\") | d }" --paginate',
    `cat query.graphql; gh api graphql ${query}`,
    "gh api graphql --paginate;",
    "gh api graphql --paginate 2>&1 | tail -q -n 5",
    "grep -q needle notes.md; gh api graphql --paginate",
    'gh api graphql --paginate -F query=@- <<EOF\nquery { a(b: "it\'s; c") | d }\nEOF',
    "gh api graphql --paginate -F query=@- <<'EOF' | tail -5\nquery { a }\nEOF\n",
    "gh api graphql --paginate -F query=@- <<-EOF\n\tquery { a }\n\tEOF",
    "cat <<A <<B; gh api graphql --paginate\na's\nA\nb\nB",
    `gh api graphql --paginate -f query="$(cat <<'EOF'\nquery { a(b: "c") }\nEOF\n)"`,
    "gh api graphql --silent=false --paginate 2>/dev/null",
    "gh api graphql --paginate 2>> errors.log",
    "gh api graphql --paginate >&2",
    "gh api graphql --paginate 10>/dev/null",
    "gh api graphql --paginate -f q=stars:\\>100",
    "gh api graphql --paginate | tail --silent",
    "gh api graphql --paginate -F query=@- <<'EOF'\nquery { a } # C:\\\nEOF",
  ])("flags an error after the JSON that %s prints", (command) => {
    for (const error of errors) {
      expect(classify(command, `${quoted}${error}\n`)).toMatchObject({
        outage: true,
        evidence: error,
      });
    }
  });

  // The reply goes elsewhere, so any text before the error is another command's.
  it.each([
    "gh api graphql --paginate > out.json",
    "gh api graphql --paginate >out.json 2>&1",
    "gh api graphql --paginate 1>> out.json",
    "gh api graphql --paginate 2>&1 | tail -5 > out.txt",
    "gh api graphql -F query=@- --silent <<EOF\nquery { a }\nEOF",
    "gh api graphql --silent=true --paginate",
  ])("counts only an error with no text before it for %s", (command) => {
    for (const error of errors) {
      expect(classify(`cat notes.md; ${command}`, `We saw:\n${error}\n`)).toMatchObject({
        outage: false,
      });
      expect(classify(command, `${error}\n`)).toMatchObject({ outage: true, evidence: error });
      expect(classify(command, `Exit code 1\nStarting\n${error}\n`)).toMatchObject({
        outage: true,
      });
    }
  });

  it("reads a command with a long run of spaces without stalling", () => {
    const command = `gh api graphql --paginate${" ".repeat(300_000)}&& cat notes.md`;
    expect(classify(command, `We saw this:\n${errors[0]}`)).toMatchObject({ outage: false });
  });
});
