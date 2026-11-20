import { readFile } from "node:fs/promises";

import { InvalidArgumentError, type Command } from "commander";

import {
  AccountClient,
  AccountSignInRequiredError,
  confirmationCredits,
  describeResult,
  needsConsent,
  type McpToolResult,
} from "../account/mcp.js";
import { DEFAULT_MCP_URL, login, revoke } from "../account/oauth.js";
import { uploadFiles } from "../account/upload.js";
import { deleteSession, readSession, sessionPath, writeSession, type AccountSession } from "../account/store.js";
import { CLI_VERSION } from "../version.js";
import { inferUploadContentType, outputValue, type CliIo } from "./io.js";

/**
 * Account mode: sign in with a PopNow account (OAuth) and use the same tools as Claude, ChatGPT
 * and the other MCP apps, paid in PopNow credits. API-key commands stay as they are and show USD;
 * which one a command uses depends only on how you signed in.
 */

export interface AccountCommandContext {
  io: CliIo;
  json: () => boolean;
  fetch: typeof fetch;
  homeDir?: string;
  /** Marks the command as failed without throwing (exit code 1). */
  fail: () => void;
}

export const PRICING_URL = "https://popnow.ai/pricing";

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function positiveInteger(value: string): number {
  const parsed = Number(value);
  if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError("must be a positive whole number of credits");
  }
  return parsed;
}

/** `--arg key=value`: the value is read as JSON when it parses (numbers, true/false, objects), else as text. */
export function parseArgPairs(pairs: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    if (at <= 0) throw new InvalidArgumentError(`--arg needs key=value, got "${pair}"`);
    const key = pair.slice(0, at);
    const raw = pair.slice(at + 1);
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      value = raw;
    }
    out[key] = value;
  }
  return out;
}

export async function loadSession(context: AccountCommandContext): Promise<AccountSession | undefined> {
  return readSession(sessionPath(context.io.env, context.homeDir));
}

export function accountClient(context: AccountCommandContext, session: AccountSession): AccountClient {
  const path = sessionPath(context.io.env, context.homeDir);
  return new AccountClient({
    fetch: context.fetch,
    session,
    onSession: (next) => writeSession(path, next),
    clientVersion: CLI_VERSION,
  });
}

async function requireSession(context: AccountCommandContext): Promise<AccountSession> {
  const session = await loadSession(context);
  if (!session) throw new AccountSignInRequiredError();
  return session;
}

function printResult(result: McpToolResult, context: AccountCommandContext): void {
  if (context.json()) {
    outputValue(result, true, context.io);
    return;
  }
  for (const line of describeResult(result)) context.io.stdout(`${line}\n`);
}

/** Prints the credit balance through the account's check_balance tool. */
export async function printAccountBalance(context: AccountCommandContext): Promise<void> {
  const result = await accountClient(context, await requireSession(context)).callTool("check_balance", {});
  printResult(result, context);
  if (!context.json()) context.io.stdout(`Credit packs: ${PRICING_URL}\n`);
}

export function registerAccountCommands(program: Command, context: AccountCommandContext): void {
  const { io } = context;
  program
    .command("login")
    .description("sign in with your PopNow account in the browser to create with your credits")
    .option("--no-browser", "print the sign-in link instead of opening a browser")
    .action(async (options: { browser?: boolean }) => {
      const mcpUrl = io.env.POPNOW_MCP_URL ?? DEFAULT_MCP_URL;
      if (options.browser !== false) io.stderr("Opening PopNow sign-in in your browser…\n");
      const session = await login({
        fetch: context.fetch,
        mcpUrl,
        openUrl: (url) => io.openUrl(url),
        showUrl: (url) => io.stderr(`Open this link to sign in:\n${url}\n`),
        noBrowser: options.browser === false,
      });
      await writeSession(sessionPath(io.env, context.homeDir), session);
      if (context.json()) {
        outputValue({ signedIn: true, mode: "account", scope: session.scope ?? null }, true, io);
        return;
      }
      io.stdout("Signed in to PopNow. Try `popnow tools`, or `popnow balance` to see your credits.\n");
    });

  program
    .command("logout")
    .description("sign out of your PopNow account on this computer")
    .action(async () => {
      const path = sessionPath(io.env, context.homeDir);
      const session = await readSession(path);
      if (session) await revoke(context.fetch, session);
      await deleteSession(path);
      if (context.json()) outputValue({ signedIn: false }, true, io);
      else io.stdout(session ? "Signed out of PopNow.\n" : "You were not signed in.\n");
    });

  program
    .command("whoami")
    .description("show whether commands use your PopNow account (credits) or an API key (USD)")
    .action(async () => {
      const session = await loadSession(context);
      const key = Boolean(io.env.POPNOW_API_KEY);
      const status = {
        account: session ? { signedIn: true, server: session.mcpUrl } : { signedIn: false },
        apiKey: key,
      };
      if (context.json()) {
        outputValue(status, true, io);
        return;
      }
      io.stdout(
        session
          ? "PopNow account: signed in. `popnow tools`, `popnow run` and `popnow balance` use your credits.\n"
          : "PopNow account: not signed in. Run `popnow login` to use your credits.\n",
      );
      io.stdout(
        key
          ? "API key: POPNOW_API_KEY is set. API commands (models, jobs, files, usage) bill in USD.\n"
          : "API key: not set. API commands need POPNOW_API_KEY.\n",
      );
    });

  program
    .command("tools")
    .description("list what your PopNow account can do from the terminal (images, video, music, voice, ads, games…)")
    .option("--search <text>", "only tools whose name or description contains this text")
    .action(async (options: { search?: string }) => {
      const tools = await accountClient(context, await requireSession(context)).listTools();
      const needle = options.search?.toLowerCase();
      const shown = needle
        ? tools.filter((tool) => `${tool.name} ${tool.title ?? ""} ${tool.description ?? ""}`.toLowerCase().includes(needle))
        : tools;
      if (context.json()) {
        outputValue(shown, true, io);
        return;
      }
      for (const tool of shown) io.stdout(`${tool.name.padEnd(30)} ${tool.title ?? ""}\n`);
      io.stdout(`${shown.length} tools. Run one with: popnow run <tool> --arg key=value\n`);
    });

  program
    .command("upload")
    .argument("<files...>", "photos, videos or audio on this computer (up to 10)")
    .description("put local files into your PopNow account and print their popnow:// links for `popnow run`")
    .action(async (files: string[]) => {
      const api = accountClient(context, await requireSession(context));
      const links = await uploadFiles(
        api,
        context.fetch,
        files.map((path) => ({ path, contentType: inferUploadContentType(path) })),
      );
      if (context.json()) {
        outputValue(files.map((path, i) => ({ file: path, link: links[i] })), true, io);
        return;
      }
      files.forEach((path, i) => io.stdout(`${links[i]}  ${path}\n`));
    });

  program
    .command("run")
    .argument("<tool>", "tool name from `popnow tools`, for example create_image")
    .description("run a PopNow tool with your account; paid runs show the price in credits and ask first")
    .option("--arg <key=value>", "one argument (repeatable); values that parse as JSON are sent as JSON", collect, [])
    .option("--args <json>", "all arguments as one JSON object")
    .option("--args-file <path>", "read the arguments JSON from a file, or - for stdin")
    .option("--file <key=path>", "upload a local file and pass its popnow:// link as this argument (repeatable)", collect, [])
    .option("--max-credits <credits>", "approve up to this many credits without asking (for scripts)", positiveInteger)
    .option("--consent", "confirm that any real person in your photos, video or audio is you or agreed, and nobody is under 18")
    .option("-y, --yes", "approve the quoted price without asking")
    .action(
      async (
        tool: string,
        options: { arg: string[]; file: string[]; args?: string; argsFile?: string; maxCredits?: number; consent?: boolean; yes?: boolean },
      ) => {
        let args: Record<string, unknown> = {};
        if (options.argsFile !== undefined) {
          const text = options.argsFile === "-" ? await io.readStdin() : await readFile(options.argsFile, "utf8");
          args = JSON.parse(text) as Record<string, unknown>;
        } else if (options.args !== undefined) {
          args = JSON.parse(options.args) as Record<string, unknown>;
        }
        if (args === null || typeof args !== "object" || Array.isArray(args)) {
          throw new InvalidArgumentError("arguments must be a JSON object");
        }
        args = { ...args, ...parseArgPairs(options.arg) };
        if (options.consent) args.consent = true;
        // A limit given either way (--max-credits or --arg max_credits=…) is the user's ceiling.
        if (options.maxCredits !== undefined) args.max_credits = options.maxCredits;
        const limit = typeof args.max_credits === "number" ? args.max_credits : undefined;

        const api = accountClient(context, await requireSession(context));
        if (options.file.length > 0) {
          const pairs = options.file.map((pair) => {
            const at = pair.indexOf("=");
            if (at <= 0) throw new InvalidArgumentError(`--file needs key=path, got "${pair}"`);
            return { key: pair.slice(0, at), path: pair.slice(at + 1) };
          });
          const links = await uploadFiles(
            api,
            context.fetch,
            pairs.map(({ path }) => ({ path, contentType: inferUploadContentType(path) })),
          );
          pairs.forEach(({ key }, i) => {
            args[key] = links[i];
          });
        }
        const call = async (callArgs: Record<string, unknown>): Promise<McpToolResult> => {
          try {
            return await api.callTool(tool, callArgs);
          } catch (error) {
            if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
              throw new Error(
                "PopNow took too long to answer. It may still be making this: check `popnow run list_my_creations` and `popnow balance` before you run it again.",
              );
            }
            throw error;
          }
        };
        let result = await call(args);
        if (needsConsent(result) && args.consent !== true) {
          printResult(result, context);
          io.stderr("This needs your consent about the people in your media. Read the message above, then run again with --consent.\n");
          context.fail();
          return;
        }
        const credits = confirmationCredits(result);
        if (credits !== undefined) {
          if (limit !== undefined) {
            // A limit the user set is never raised: not by --yes and not by a prompt.
            printResult(result, context);
            io.stderr(
              credits > limit
                ? `Nothing was charged: this costs ${credits} credits, more than your limit of ${limit}.\n`
                : `Nothing was charged: PopNow asked to confirm ${credits} credits. Run it again with --max-credits ${credits} to go ahead.\n`,
            );
            context.fail();
            return;
          }
          const approved = options.yes || (io.stdinIsTTY && (await io.confirm(`This costs ${credits} credits.`)));
          if (!approved) {
            printResult(result, context);
            io.stderr(`Nothing was charged. To go ahead: popnow run ${tool} … --max-credits ${credits}\n`);
            context.fail();
            return;
          }
          result = await call({ ...args, max_credits: credits });
          if (confirmationCredits(result) !== undefined) {
            // The price went up between the two calls: ask again rather than follow it.
            printResult(result, context);
            io.stderr("The price changed before it started. Nothing was charged; run the command again to see the new price.\n");
            context.fail();
            return;
          }
        }
        printResult(result, context);
        if (result.isError) context.fail();
      },
    );
}
