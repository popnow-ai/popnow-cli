import type { AccountSession } from "./store.js";
/**
 * Sign-in with a PopNow account for the terminal: OAuth 2.1 authorization code with PKCE, a
 * dynamically registered public client and a loopback redirect (RFC 8252), the same flow MCP
 * clients such as Claude Code use against https://api.popnow.ai/mcp. No API key is involved.
 */
export declare const DEFAULT_MCP_URL = "https://api.popnow.ai/mcp";
export declare const SCOPES = "generate read";
export interface AuthServer {
    issuer: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    registrationEndpoint: string;
    revocationEndpoint?: string;
}
type Fetch = typeof fetch;
/** Only https, except a server on this computer (for local testing). */
export declare function requireSecure(raw: string, what: string): URL;
/** Finds the authorization server from the MCP endpoint's protected-resource metadata (RFC 9728). */
export declare function discover(fetchImpl: Fetch, mcpUrl: string): Promise<AuthServer>;
export declare function registerClient(fetchImpl: Fetch, server: AuthServer, redirectUri: string): Promise<string>;
export declare function pkcePair(): {
    verifier: string;
    challenge: string;
};
export interface Loopback {
    redirectUri: string;
    /**
     * Resolves with the authorization code once the browser comes back with the right state (and issuer,
     * when the server sends one). Replies that don't match get a 400 and the wait goes on.
     */
    code: (state: string, issuer: string, timeoutMs?: number) => Promise<string>;
    close: () => void;
}
/** A one-shot HTTP listener on 127.0.0.1 with a random port, for the OAuth redirect. */
export declare function startLoopback(): Promise<Loopback>;
export declare function authorizeUrl(server: AuthServer, options: {
    clientId: string;
    redirectUri: string;
    state: string;
    challenge: string;
    resource: string;
}): string;
export interface LoginOptions {
    fetch: Fetch;
    mcpUrl: string;
    /** Opens the sign-in link in a browser; returns false when nothing could be opened. */
    openUrl: (url: string) => Promise<boolean>;
    /** Prints the sign-in link so it can be opened by hand. */
    showUrl: (url: string) => void;
    noBrowser?: boolean;
    now?: () => number;
    timeoutMs?: number;
}
export declare function login(options: LoginOptions): Promise<AccountSession>;
/** Uses the refresh token; throws when there is none or the server refuses it. */
export declare function refresh(fetchImpl: Fetch, session: AccountSession, now?: number): Promise<AccountSession>;
/** Best effort: a failed revocation never blocks signing out locally. */
export declare function revoke(fetchImpl: Fetch, session: AccountSession): Promise<boolean>;
export {};
