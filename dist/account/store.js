import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
/** `POPNOW_CONFIG_DIR`, else `%APPDATA%\popnow` on Windows, else `$XDG_CONFIG_HOME/popnow` or `~/.config/popnow`. */
export function configDirectory(env, home = homedir()) {
    if (env.POPNOW_CONFIG_DIR)
        return env.POPNOW_CONFIG_DIR;
    if (process.platform === "win32" && env.APPDATA)
        return join(env.APPDATA, "popnow");
    return join(env.XDG_CONFIG_HOME || join(home, ".config"), "popnow");
}
export function sessionPath(env, home) {
    return join(configDirectory(env, home), "account.json");
}
export async function readSession(path) {
    let text;
    try {
        text = await readFile(path, "utf8");
    }
    catch (error) {
        if (error.code === "ENOENT")
            return undefined;
        throw error;
    }
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        return undefined; // a damaged file counts as signed out; `popnow login` writes a fresh one
    }
    if (value === null || typeof value !== "object")
        return undefined;
    if (typeof value.accessToken !== "string" ||
        typeof value.clientId !== "string" ||
        typeof value.tokenEndpoint !== "string" ||
        typeof value.mcpUrl !== "string" ||
        typeof value.issuer !== "string") {
        return undefined;
    }
    return value;
}
export async function writeSession(path, session) {
    const dir = dirname(path);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700).catch(() => undefined);
    // Write a new private file and move it into place, so the tokens never sit in a file other users can read.
    const temp = `${path}.${process.pid}.tmp`;
    await writeFile(temp, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 });
    await chmod(temp, 0o600).catch(() => undefined);
    await rename(temp, path);
}
export async function deleteSession(path) {
    await rm(path, { force: true });
}
