import type { AccountSession } from "./store.js";
export interface McpTool {
    name: string;
    title?: string;
    description?: string;
    inputSchema?: unknown;
}
export interface McpContent {
    type: string;
    text?: string;
    data?: string;
    mimeType?: string;
    uri?: string;
    resource?: {
        uri?: string;
        text?: string;
        mimeType?: string;
    };
}
export interface McpToolResult {
    content?: McpContent[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
}
export declare class AccountSignInRequiredError extends Error {
    constructor(message?: string);
}
type Fetch = typeof fetch;
export interface AccountClientOptions {
    fetch: Fetch;
    session: AccountSession;
    /** Called with a refreshed session so the caller can save it. */
    onSession: (session: AccountSession) => Promise<void>;
    clientVersion: string;
    now?: () => number;
}
export declare class AccountClient {
    private readonly options;
    private session;
    private sessionId;
    private protocolVersion;
    private initialized;
    private nextId;
    constructor(options: AccountClientOptions);
    /** The MCP endpoint this client talks to. */
    get endpoint(): string;
    private now;
    private renew;
    private post;
    private request;
    private initialize;
    listTools(): Promise<McpTool[]>;
    callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult>;
}
/** The credit price a tool asks the user to confirm, when it stopped to ask. */
export declare function confirmationCredits(result: McpToolResult): number | undefined;
/** Whether a tool stopped to ask for consent about people in the user's media. */
export declare function needsConsent(result: McpToolResult): boolean;
/** Text and links from a tool result, for people reading a terminal. */
export declare function describeResult(result: McpToolResult): string[];
export {};
