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

  it("still flags a real failure", () => {
    expect(classify("gh api --paginate graphql", "gh: HTTP 502")).toMatchObject({ outage: true });
  });

  it("does not take graphql from a later command", () => {
    expect(classify("gh api user; echo graphql", quoted)).toMatchObject({ outage: true });
  });
});
