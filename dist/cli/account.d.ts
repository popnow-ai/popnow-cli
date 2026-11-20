import { type Command } from "commander";
import { AccountClient } from "../account/mcp.js";
import { type AccountSession } from "../account/store.js";
import { type CliIo } from "./io.js";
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
export declare const PRICING_URL = "https://popnow.ai/pricing";
/** `--arg key=value`: the value is read as JSON when it parses (numbers, true/false, objects), else as text. */
export declare function parseArgPairs(pairs: readonly string[]): Record<string, unknown>;
export declare function loadSession(context: AccountCommandContext): Promise<AccountSession | undefined>;
export declare function accountClient(context: AccountCommandContext, session: AccountSession): AccountClient;
/** Prints the credit balance through the account's check_balance tool. */
export declare function printAccountBalance(context: AccountCommandContext): Promise<void>;
export declare function registerAccountCommands(program: Command, context: AccountCommandContext): void;
