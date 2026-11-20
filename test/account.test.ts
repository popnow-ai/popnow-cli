import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseArgPairs } from "../src/cli/account.js";
import { runCli } from "../src/cli/program.js";
import { captureIo } from "./helpers.js";

/** A fake PopNow sign-in server and account MCP endpoint on 127.0.0.1. */
interface Fake {
  origin: string;
  server: Server;
  calls: { method: string; name?: string; args?: Record<string, unknown>; auth?: string }[];
  tokens: { issued: number; refreshed: number; revoked: string[] };
  registered: unknown[];
  uploads: string[];
  uploadedNames: string[];
  /** When set, the next MCP request with this token gets a 401 once. */
  expire?: string | undefined;
}

function body(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

async function startFake(): Promise<Fake> {
  const fake: Fake = {
    origin: "",
    server: createServer(),
    calls: [],
    tokens: { issued: 0, refreshed: 0, revoked: [] },
    registered: [],
    uploads: [],
    uploadedNames: [],
  };
  const codes = new Map<string, string>();
  fake.server.on("request", async (request, response) => {
    const url = new URL(request.url ?? "/", fake.origin);
    const json = (status: number, value: unknown, headers: Record<string, string> = {}): void => {
      response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
    };
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      json(200, { resource: `${fake.origin}/mcp`, authorization_servers: [fake.origin] });
    } else if (url.pathname === "/.well-known/oauth-authorization-server") {
      json(200, {
        issuer: fake.origin,
        authorization_endpoint: `${fake.origin}/oauth/authorize`,
        token_endpoint: `${fake.origin}/oauth/token`,
        registration_endpoint: `${fake.origin}/oauth/register`,
        revocation_endpoint: `${fake.origin}/oauth/revoke`,
      });
    } else if (url.pathname === "/oauth/register") {
      const reg = JSON.parse(await body(request)) as { redirect_uris: string[] };
      fake.registered.push(reg);
      json(201, { client_id: "pnc_test", redirect_uris: reg.redirect_uris });
    } else if (url.pathname === "/oauth/authorize") {
      const p = url.searchParams;
      expect(p.get("code_challenge_method")).toBe("S256");
      expect(p.get("resource")).toBe(`${fake.origin}/mcp`);
      expect(p.get("scope")).toBe("generate read");
      codes.set("code-1", p.get("code_challenge") ?? "");
      const back = new URL(p.get("redirect_uri") ?? "");
      back.searchParams.set("code", "code-1");
      back.searchParams.set("state", p.get("state") ?? "");
      back.searchParams.set("iss", fake.origin);
      response.writeHead(302, { location: back.toString() }).end();
    } else if (url.pathname === "/oauth/token") {
      const form = new URLSearchParams(await body(request));
      if (form.get("grant_type") === "authorization_code") {
        expect(form.get("code")).toBe("code-1");
        expect(form.get("code_verifier")).toBeTruthy();
        fake.tokens.issued++;
        json(200, { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, scope: "generate read" });
      } else {
        expect(form.get("refresh_token")).toBe("rt-1");
        fake.tokens.refreshed++;
        json(200, { access_token: "at-2", expires_in: 3600 });
      }
    } else if (url.pathname === "/oauth/revoke") {
      fake.tokens.revoked.push(new URLSearchParams(await body(request)).get("token") ?? "");
      response.writeHead(200).end();
    } else if (url.pathname.startsWith("/console/v1/upload-sessions/tok123")) {
      const rest = url.pathname.slice("/console/v1/upload-sessions/tok123".length);
      const sent = await body(request);
      fake.uploads.push(`${request.method} ${rest}`);
      if (rest === "/files") {
        const req = JSON.parse(sent) as { name: string; bytes: number; contentType: string };
        fake.uploadedNames.push(`${req.name}:${req.bytes}:${req.contentType}`);
        json(200, { code: 200, data: { fileId: `f${fake.uploadedNames.length}`, uploadUrl: `${fake.origin}/put/f${fake.uploadedNames.length}`, method: "PUT", headers: { "content-type": req.contentType } } });
      } else {
        json(200, { code: 200, data: { state: rest === "/close" ? "closed" : "open" } });
      }
    } else if (url.pathname.startsWith("/put/")) {
      fake.uploads.push(`PUT ${url.pathname}:${(await body(request)).length}`);
      response.writeHead(200).end();
    } else if (url.pathname === "/mcp") {
      const auth = request.headers.authorization ?? "";
      if (fake.expire && auth === `Bearer ${fake.expire}`) {
        fake.expire = undefined;
        response.writeHead(401).end();
        return;
      }
      const message = JSON.parse(await body(request)) as {
        id?: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      fake.calls.push({
        method: message.method,
        auth,
        ...(message.params?.name ? { name: message.params.name } : {}),
        ...(message.params?.arguments ? { args: message.params.arguments } : {}),
      });
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      let result: unknown = {};
      if (message.method === "tools/list") {
        result = { tools: [{ name: "create_image", title: "Create an image" }, { name: "check_balance", title: "Check balance" }] };
      } else if (message.method === "tools/call" && message.params?.name === "check_balance") {
        result = { content: [{ type: "text", text: "You have 12,000 credits." }] };
      } else if (message.method === "tools/call" && message.params?.name === "request_upload") {
        result = { content: [{ type: "text", text: "Upload page ready." }], structuredContent: { upload_id: "up_1", url: `${fake.origin}/upload/tok123` } };
      } else if (message.method === "tools/call" && message.params?.name === "get_upload") {
        result = {
          content: [{ type: "text", text: "1 file uploaded." }],
          structuredContent: { upload_id: "up_1", state: "closed", files: [{ popnow_link: "popnow://f/abc", name: "photo.png", type: "image/png" }] },
        };
      } else if (message.method === "tools/call" && message.params?.name === "create_image") {
        result = Number(message.params.arguments?.max_credits ?? 0) >= 450
          ? { content: [{ type: "text", text: "Done: https://media.popnow.ai/x.png" }] }
          : {
              content: [{ type: "text", text: "Needs confirmation: 450 credits." }],
              structuredContent: { needs_confirmation: true, credits: 450 },
            };
      }
      // Answer as an event stream, like the real server can.
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n\n`);
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => fake.server.listen(0, "127.0.0.1", resolve));
  fake.origin = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  return fake;
}

describe("account mode", () => {
  let fake: Fake;
  let dir: string;

  beforeEach(async () => {
    fake = await startFake();
    dir = await mkdtemp(join(tmpdir(), "popnow-account-"));
  });
  afterEach(async () => {
    fake.server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const io = (env: NodeJS.ProcessEnv = {}, tty = false) =>
    captureIo({
      env: { POPNOW_CONFIG_DIR: dir, POPNOW_MCP_URL: `${fake.origin}/mcp`, ...env },
      stdinIsTTY: tty,
      // The "browser" follows the sign-in link, which redirects back to the CLI's loopback port.
      openUrl: async (url) => {
        await fetch(url);
        return true;
      },
    });

  async function signIn(): Promise<void> {
    const captured = io();
    expect(await runCli(["node", "popnow", "login"], { io: captured.io })).toBe(0);
    expect(captured.out()).toContain("Signed in to PopNow");
  }

  it("signs in with OAuth, PKCE and a loopback redirect, and keeps the tokens private", async () => {
    await signIn();
    const reg = fake.registered[0] as { redirect_uris: string[]; token_endpoint_auth_method: string };
    expect(reg.redirect_uris[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(reg.token_endpoint_auth_method).toBe("none");
    const file = join(dir, "account.json");
    // Windows has no POSIX file modes; the file sits in the user's own profile folder there.
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(await readFile(file, "utf8")) as { accessToken: string; refreshToken: string };
    expect(saved.accessToken).toBe("at-1");
    expect(saved.refreshToken).toBe("rt-1");
  });

  it("shows the balance in credits when signed in and no API key is set", async () => {
    await signIn();
    const captured = io();
    expect(await runCli(["node", "popnow", "balance"], { io: captured.io })).toBe(0);
    expect(captured.out()).toContain("12,000 credits");
    expect(captured.out()).not.toMatch(/USD|\$/);
    expect(fake.calls.map((c) => c.method)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
  });

  it("keeps API-key commands in USD unless --account is passed", async () => {
    await signIn();
    const captured = io({ POPNOW_API_KEY: "sk-popnow-test" });
    expect(await runCli(["node", "popnow", "--account", "balance"], { io: captured.io })).toBe(0);
    expect(captured.out()).toContain("credits");
  });

  it("asks before a paid run and sends max_credits only after a yes", async () => {
    await signIn();
    const declined = io({}, false);
    expect(await runCli(["node", "popnow", "run", "create_image", "--arg", "prompt=a lighthouse"], { io: declined.io })).toBe(1);
    expect(declined.err()).toContain("Nothing was charged");
    expect(declined.err()).toContain("--max-credits 450");
    expect(fake.calls.filter((c) => c.name === "create_image")).toHaveLength(1);

    const approved = io();
    expect(
      await runCli(["node", "popnow", "run", "create_image", "--arg", "prompt=a lighthouse", "--yes"], { io: approved.io }),
    ).toBe(0);
    const runs = fake.calls.filter((c) => c.name === "create_image");
    expect(runs.at(-1)?.args).toEqual({ prompt: "a lighthouse", max_credits: 450 });
    expect(approved.out()).toContain("https://media.popnow.ai/x.png");
  });

  it("never raises a --max-credits limit, even with --yes", async () => {
    await signIn();
    const captured = io();
    expect(
      await runCli(["node", "popnow", "run", "create_image", "--arg", "prompt=x", "--max-credits", "100", "--yes"], { io: captured.io }),
    ).toBe(1);
    expect(captured.err()).toContain("more than your limit of 100");
    const runs = fake.calls.filter((c) => c.name === "create_image");
    expect(runs).toHaveLength(1);
    expect(runs[0]?.args).toEqual({ prompt: "x", max_credits: 100 });
  });

  it("ignores a stray callback with the wrong state and keeps waiting", async () => {
    const captured = captureIo({
      env: { POPNOW_CONFIG_DIR: dir, POPNOW_MCP_URL: `${fake.origin}/mcp` },
      openUrl: async (url) => {
        const redirect = new URL(new URL(url).searchParams.get("redirect_uri") ?? "");
        redirect.searchParams.set("code", "evil");
        redirect.searchParams.set("state", "wrong");
        expect((await fetch(redirect)).status).toBe(400);
        await fetch(url);
        return true;
      },
    });
    expect(await runCli(["node", "popnow", "login"], { io: captured.io })).toBe(0);
    expect(captured.err()).toContain("/oauth/authorize?");
  });

  it("treats a damaged sign-in file as signed out", async () => {
    await writeFile(join(dir, "account.json"), "{not json");
    const captured = io();
    expect(await runCli(["node", "popnow", "logout"], { io: captured.io })).toBe(0);
    expect(captured.out()).toContain("not signed in");
  });

  it("uploads a local file through an upload window and passes its link to the tool", async () => {
    await signIn();
    const photo = join(dir, "photo.png");
    await writeFile(photo, Buffer.from([1, 2, 3, 4]));
    const captured = io();
    expect(
      await runCli(["node", "popnow", "run", "create_image", "--file", `image_url=${photo}`, "--max-credits", "450"], { io: captured.io }),
    ).toBe(0);
    expect(fake.uploadedNames).toEqual(["photo.png:4:image/png"]);
    expect(fake.uploads).toEqual(["POST /files", "PUT /put/f1:4", "POST /files/f1/commit", "POST /close"]);
    const runs = fake.calls.filter((c) => c.name === "create_image");
    expect(runs.at(-1)?.args).toEqual({ image_url: "popnow://f/abc", max_credits: 450 });
  });

  it("refreshes an expired token once and saves the new one", async () => {
    await signIn();
    fake.expire = "at-1";
    const captured = io();
    expect(await runCli(["node", "popnow", "tools"], { io: captured.io })).toBe(0);
    expect(captured.out()).toContain("create_image");
    expect(fake.tokens.refreshed).toBe(1);
    const saved = JSON.parse(await readFile(join(dir, "account.json"), "utf8")) as { accessToken: string; refreshToken: string };
    expect(saved.accessToken).toBe("at-2");
    expect(saved.refreshToken).toBe("rt-1");
  });

  it("signs out, revokes the tokens and removes the file", async () => {
    await signIn();
    const captured = io();
    expect(await runCli(["node", "popnow", "logout"], { io: captured.io })).toBe(0);
    expect(fake.tokens.revoked).toEqual(["rt-1", "at-1"]);
    await expect(stat(join(dir, "account.json"))).rejects.toThrow();
  });

  it("tells you to sign in when there is no account session", async () => {
    const captured = io();
    expect(await runCli(["node", "popnow", "tools"], { io: captured.io })).toBe(1);
    expect(captured.err()).toContain("popnow login");
  });
});

describe("parseArgPairs", () => {
  it("reads JSON values and keeps other text as strings", () => {
    expect(parseArgPairs(["duration_seconds=5", "prompt=a cat", "consent=true", "size={\"w\":1}"])).toEqual({
      duration_seconds: 5,
      prompt: "a cat",
      consent: true,
      size: { w: 1 },
    });
  });
});
