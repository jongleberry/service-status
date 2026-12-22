import { describe, expect, it } from "vitest";
import {
  classify,
  firstMatch,
  isNetworkCommand,
  programs,
} from "../plugins/service-status/hooks/lib/classify.js";
import { DEFAULT_SERVICES } from "../plugins/service-status/hooks/lib/nudge.js";
import {
  loadServices,
  serviceCommandMatcher,
  serviceMentioner,
} from "../plugins/service-status/hooks/lib/services.js";

describe("classify", () => {
  it("flags a bare gh status after an HTML response body", () => {
    expect(classify("gh api graphql", "<html>Bad Gateway</html>gh: HTTP 502")).toEqual({
      outage: true,
      signal: "http-5xx",
      evidence: "gh: HTTP 502",
    });
  });

  it.each([
    ["gh api graphql", '{"message":"Bad Gateway"}'],
    ["gh api repos/acme/app/issues", "<html>Bad Gateway</html>\n"],
  ])("flags the gh diagnostic after a response body for %s", (command, body) => {
    const diagnostic = "gh: Bad Gateway (HTTP 502)";
    expect(classify(command, body + diagnostic)).toEqual({
      outage: true,
      signal: "http-5xx",
      evidence: diagnostic,
    });
  });

  it.each([
    [
      "git push origin main",
      "error: RPC failed; HTTP 503 curl 22 The requested URL returned error: 503",
      "http-5xx",
    ],
    ["git fetch", "fatal: the remote end hung up unexpectedly\nfatal: early EOF", "git-rpc"],
    ["gh api graphql", "gh: HTTP 502", "http-5xx"],
    ["gh pr view 123", "HTTP 502: Bad Gateway (https://api.github.com/graphql)", "http-5xx"],
    [
      "pnpm install",
      "ERR_PNPM_META_FETCH_FAIL GET https://registry.npmjs.org/vitest: Service Unavailable",
      "http-5xx-text",
    ],
    ["npm install", "npm error code ECONNRESET\nnpm error network aborted", "conn-reset"],
    [
      "docker pull node:24",
      'Error response from daemon: Get "https://registry-1.docker.io/v2/": net/http: TLS handshake timeout',
      "timeout",
    ],
    [
      "curl -s https://api.anthropic.com/v1/messages",
      '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      "overloaded",
    ],
    [
      "git clone https://github.com/acme/app",
      "fatal: unable to access 'https://github.com/acme/app/': Could not resolve host: github.com",
      "dns",
    ],
    [
      "cargo build",
      "warning: spurious network error: the service is temporarily unavailable",
      "temporarily-unavailable",
    ],
  ])("flags %s", (command, output, signal) => {
    const r = classify(command, output);
    expect(r).toMatchObject({ outage: true, signal });
    expect(r.evidence.length).toBeGreaterThan(0);
  });

  it.each([
    ["gh api graphql", '{"body":"gh: Bad Gateway (HTTP 502)"}', "quoted-content"],
    ["gh api graphql", "Issue body\ngh: Bad Gateway (HTTP 502)", "quoted-content"],
    ["gh api graphql", "Issue body\nThe page returns HTTP 500", "quoted-content"],
    [
      "git push",
      "fatal: unable to access: Could not resolve host: github.com (Operation not permitted)",
      "sandbox",
    ],
    ["curl https://x.io", "curl: (56) CONNECT tunnel failed, response 403", "proxy-refusal"],
    ["gh api user", "HTTP 401: Bad credentials (https://api.github.com/user)", "auth"],
    ["git push", "remote: Repository not found.\nfatal: repository not found", "not-found"],
    ["gh api search/code", "HTTP 403: API rate limit exceeded for user", "rate-limit"],
    ["npm install", "", "no-output"],
    ["pnpm test", "AssertionError: expected 1 to equal 2", "test-assertion"],
    ["pnpm vitest", "Error: Test timed out in 5000ms. ECONNRESET in fixture", "unknown-service"],
    [
      "npm test",
      "FetchError: request to http://localhost:3000 failed, reason: socket hang up",
      "local-daemon",
    ],
    ["node server.js", "Error: read ECONNRESET", "unknown-service"],
  ])("does not flag %s (%s)", (command, output, reason) => {
    expect(classify(command, output)).toEqual({ outage: false, reason });
  });

  it("truncates long evidence lines", () => {
    const r = classify("gh api x", `HTTP 503 ${"x".repeat(400)}`);
    expect(r.evidence).toHaveLength(200);
    expect(r.evidence.endsWith("...")).toBe(true);
  });

  it("returns the matched line, not the whole output", () => {
    expect(firstMatch([{ id: "a", re: /boom/ }], "one\ntwo boom\nthree")).toEqual({
      id: "a",
      line: "two boom",
    });
    expect(firstMatch([{ id: "a", re: /boom/ }], "boom")).toEqual({ id: "a", line: "boom" });
  });
});

describe("isNetworkCommand", () => {
  it.each(["git push", "cd app && pnpm install", "(gh pr list)", "aws s3 ls", "go mod download"])(
    "yes: %s",
    (c) => {
      expect(isNetworkCommand(c)).toBe(true);
    },
  );
  it.each(["git status", "pnpm-lint", "pnpm test", "npx vitest", "node build.js", "tsc -p ."])(
    "no: %s",
    (c) => {
      expect(isNetworkCommand(c)).toBe(false);
    },
  );
});

describe("gating", () => {
  it("ignores log readers and test runners", () => {
    expect(classify("tail -30 ci.log", "HTTP 503 from upstream")).toEqual({
      outage: false,
      reason: "local-command",
    });
    expect(classify("cd app && sed -n 1,9p x.log | grep 503", "error: 503")).toEqual({
      outage: false,
      reason: "local-command",
    });
  });

  it("lets a wrapper CLI count when the text names a known service", () => {
    expect(
      classify("my-tool sync", "GitHub GraphQL request failed: 502", () => true),
    ).toMatchObject({ outage: true });
  });

  it("prefers a network command over a leading reader", () => {
    expect(classify("cat a.log; gh api x", "gh: HTTP 503")).toMatchObject({ outage: true });
  });
});

describe("programs", () => {
  it.each([
    ["m365 status", ["m365"]],
    ["cd app && FOO=1 netlify deploy | jq .", ["cd", "netlify", "jq"]],
    ["(stripe listen)", ["stripe"]],
    ["'quoted' arg; ./gradlew test", ["gradlew"]],
    ["/usr/local/bin/stripe listen", ["stripe"]],
    [`TAG="release candidate" m365 status`, ["m365"]],
    [`echo "old | m365 status" | node notify.js`, ["echo", "node"]],
  ])("%s", (command, expected) => {
    expect(programs(command)).toEqual(expected);
  });
});

describe("directory CLIs without a host in the output", () => {
  const services = loadServices(DEFAULT_SERVICES);
  const run = (command, output) =>
    classify(command, output, serviceMentioner(services), serviceCommandMatcher(services));

  it.each([
    ["m365 status", "Error: connect ETIMEDOUT"],
    ["stripe listen", "Error: 502 Bad Gateway"],
    ["cd site && NODE_ENV=production netlify deploy --prod", "Error: socket hang up"],
  ])("flags %s", (command, output) => {
    expect(run(command, output)).toMatchObject({ outage: true });
  });

  it.each([
    ["xcodebuild test -scheme App", "Error: connect ETIMEDOUT", "unknown-service"],
    ["gradlew test", "java.net.SocketException: ECONNRESET", "unknown-service"],
    ["prisma migrate deploy", "Error: connect ETIMEDOUT", "unknown-service"],
    ["node sync.js m365 | tee out.log", "Error: connect ETIMEDOUT", "unknown-service"],
    ["echo m365 | node notify.js", "Error: connect ETIMEDOUT", "local-command"],
    [`echo "old | m365 status" | node notify.js`, "Error: connect ETIMEDOUT", "local-command"],
    ["pnpm vitest", "Error: Test timed out in 5000ms. ECONNRESET in fixture", "unknown-service"],
    ["npx vitest run", "Error: read ECONNRESET", "local-command"],
    ["git status", "Error: connect ETIMEDOUT", "local-command"],
    ["sam local invoke Fn", "Error: connect ETIMEDOUT", "unknown-service"],
  ])("does not flag %s", (command, output, reason) => {
    expect(run(command, output)).toEqual({ outage: false, reason });
  });
});
