/**
 * What `popnow login` keeps on disk: the OAuth client it registered and the tokens for the
 * PopNow account. The file is created with mode 0600 inside a 0700 folder; nothing here is an
 * API key, and the CLI never prints the tokens.
 */
export interface AccountSession {
    /** OAuth issuer the tokens came from, for example https://api.popnow.ai. */
    issuer: string;
    /** The MCP endpoint the tokens are for (the OAuth resource). */
    mcpUrl: string;
    tokenEndpoint: string;
    revocationEndpoint?: string;
    clientId: string;
    accessToken: string;
    refreshToken?: string;
    /** Unix milliseconds; absent when the server did not say. */
    expiresAt?: number;
    scope?: string;
}
/** `POPNOW_CONFIG_DIR`, else `%APPDATA%\popnow` on Windows, else `$XDG_CONFIG_HOME/popnow` or `~/.config/popnow`. */
export declare function configDirectory(env: NodeJS.ProcessEnv, home?: string): string;
export declare function sessionPath(env: NodeJS.ProcessEnv, home?: string): string;
export declare function readSession(path: string): Promise<AccountSession | undefined>;
export declare function writeSession(path: string, session: AccountSession): Promise<void>;
export declare function deleteSession(path: string): Promise<void>;
