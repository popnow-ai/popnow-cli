import { readFile } from "node:fs/promises";
import { basename } from "node:path";
function kindOf(contentType) {
    if (contentType.startsWith("image/"))
        return "image";
    if (contentType.startsWith("video/"))
        return "video";
    if (contentType.startsWith("audio/"))
        return "audio";
    throw new TypeError(`only images, videos and audio can be uploaded (got ${contentType})`);
}
async function envelope(response) {
    const body = (await response.json().catch(() => ({})));
    if (!response.ok || body.code !== 200) {
        throw new Error(body.msg ? `upload failed: ${body.msg}` : `upload failed (${response.status})`);
    }
    return (body.data ?? {});
}
export async function uploadFiles(client, fetchImpl, files) {
    if (files.length === 0)
        return [];
    if (files.length > 10)
        throw new TypeError("upload at most 10 files at once");
    const kinds = [...new Set(files.map((file) => kindOf(file.contentType)))];
    const opened = await client.callTool("request_upload", { kinds, max_files: files.length, note: "Files from the PopNow CLI" });
    const data = opened.structuredContent ?? {};
    const uploadId = typeof data.upload_id === "string" ? data.upload_id : undefined;
    const pageUrl = typeof data.url === "string" ? data.url : undefined;
    if (!uploadId || !pageUrl)
        throw new Error("PopNow did not open an upload window");
    const token = new URL(pageUrl).pathname.split("/").filter(Boolean).at(-1) ?? "";
    const api = `${new URL(client.endpoint).origin}/console/v1/upload-sessions/${encodeURIComponent(token)}`;
    const post = (path, body) => fetchImpl(`${api}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(30_000),
    });
    const names = [];
    for (const file of files) {
        const bytes = await readFile(file.path);
        const size = bytes.length;
        const name = basename(file.path);
        names.push(name);
        const ticket = await envelope(await post("/files", { contentType: file.contentType, bytes: size, name }));
        const uploadUrl = ticket.uploadUrl;
        const fileId = ticket.fileId;
        if (typeof uploadUrl !== "string" || typeof fileId !== "string")
            throw new Error("upload failed: no upload address");
        const headers = {};
        for (const [key, value] of Object.entries((ticket.headers ?? {}))) {
            if (!/^(content-length|host)$/i.test(key))
                headers[key] = value;
        }
        const put = await fetchImpl(uploadUrl, {
            method: typeof ticket.method === "string" ? ticket.method : "PUT",
            headers,
            body: bytes,
            signal: AbortSignal.timeout(10 * 60_000),
        });
        if (!put.ok)
            throw new Error(`upload of ${name} failed (${put.status})`);
        await envelope(await post(`/files/${encodeURIComponent(fileId)}/commit`));
    }
    await post("/close").then(envelope).catch(() => undefined);
    const result = await client.callTool("get_upload", { upload_id: uploadId, wait_seconds: 0 });
    const listed = Array.isArray(result.structuredContent?.files)
        ? result.structuredContent.files
        : [];
    const links = [];
    const unused = [...listed];
    for (const name of names) {
        const at = unused.findIndex((item) => item.name === name);
        const item = at >= 0 ? unused.splice(at, 1)[0] : unused.shift();
        if (!item || typeof item.popnow_link !== "string")
            throw new Error(`PopNow did not return a link for ${name}`);
        links.push(item.popnow_link);
    }
    return links;
}
