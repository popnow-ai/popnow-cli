import type { AccountClient } from "./mcp.js";
/**
 * Puts local files into the signed-in account and returns their popnow:// links, in order.
 *
 * It uses the same upload window an AI app opens with `request_upload`: the window's link carries a
 * one-time token, the files go straight to storage through the window's public endpoints, and
 * `get_upload` hands back the links. No API key is involved.
 */
export interface LocalFile {
    path: string;
    contentType: string;
}
export declare function uploadFiles(client: AccountClient, fetchImpl: typeof fetch, files: readonly LocalFile[]): Promise<string[]>;
