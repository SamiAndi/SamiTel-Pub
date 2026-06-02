require("dotenv").config();

const express = require("express");
const rateLimit = require("express-rate-limit");
const path = require("path");
const { TelegramClient } = require("telegram");
const { StringSession } = require("telegram/sessions");

const app = express();

// ======================
// Config / Env
// ======================

const API_ID = Number(process.env.TG_API_ID);
const API_HASH = process.env.TG_API_HASH;
const SESSION = process.env.TG_SESSION;
const PORT = Number(process.env.PORT || 3000);
const MAX_DL = Number(process.env.MAX_DL || 4);
const MAX_DL_BYTES = MAX_DL * 1024 * 1024;

if (!API_ID || !API_HASH || !SESSION) {
    console.error("Missing env vars. Set TG_API_ID, TG_API_HASH, TG_SESSION in .env");
    process.exit(1);
}

// ======================
// Express setup
// ======================

app.use(express.static(path.join(__dirname, "public")));
app.set("trust proxy", true);

// ======================
// Helpers: request / misc
// ======================

function getClientIp(req) {
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.length) {
        return xff.split(",")[0].trim();
    }
    const xri = req.headers["x-real-ip"];
    if (typeof xri === "string" && xri.length) return xri.trim();
    return req.ip;
}

function normalizeUsername(u) {
    if (!u) return "";
    u = String(u).trim();
    if (u.startsWith("@")) u = u.slice(1);
    u = u.replace(/^https?:\/\/t\.me\//i, "");
    u = u.replace(/^t\.me\//i, "");
    return u.trim();
}

function toISO(unixSeconds) {
    if (!unixSeconds) return "";
    return new Date(unixSeconds * 1000).toISOString();
}

function sanitizeHeaderFilename(name) {
    let s = (name || "file.bin").toString();
    s = s.replace(/[\r\n]/g, " ");
    s = s.replace(/[\u0000-\u001F\u007F]/g, "");
    s = s.replace(/[\\/:*?"<>|]/g, "_");
    s = s.trim();
    if (!s) s = "file.bin";
    if (s.length > 160) s = s.slice(0, 160);
    return s;
}

function contentDispositionHeader(filename) {
    const fallback = filename.replace(/[^\x20-\x7E]/g, "_") || "file.bin";
    const encoded = encodeURIComponent(filename);
    return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function intToNumber(x) {
    if (x == null) return null;
    if (typeof x === "number") return x;
    if (typeof x === "bigint") return Number(x);
    if (typeof x === "string" && x.trim() !== "" && !Number.isNaN(Number(x))) return Number(x);
    if (typeof x === "object" && "value" in x) return Number(x.value);
    return null;
}

// ======================
// Rate limiters
// ======================

const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => getClientIp(req),
    message: { ok: false, error: "Too many requests. Please try again in a minute." },
});
app.use("/api/", apiLimiter);

const downloadLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => getClientIp(req),
    message: `Too many downloads. Please try again in a minute.`,
});
app.use("/download/", downloadLimiter);

// ======================
// Telegram: message/media classification
// ======================

const JUNK_TYPES = new Set(["tg_storyboard", "tg_storyboardmap", "hls"]);

function getMessageType(msg) {
    const text = (msg?.message || "").trim();
    const media = msg?.media;

    if (!media) return text ? "text" : "unknown";

    const m = media.className || "media";
    if (m === "MessageMediaDocument") return "document";
    if (m === "MessageMediaPhoto") return "photo";
    if (m === "MessageMediaPoll") return "poll";
    if (m === "MessageMediaWebPage") return "webpage";
    if (m === "MessageMediaContact") return "contact";
    if (m === "MessageMediaGeo" || m === "MessageMediaGeoLive") return "location";
    if (m === "MessageMediaVenue") return "venue";
    if (m === "MessageMediaDice") return "dice";
    if (m === "MessageMediaGame") return "game";

    return "media";
}

function classifyDocument(doc) {
    const mime = String(doc?.mimeType || "").toLowerCase();
    const attrs = Array.isArray(doc?.attributes) ? doc.attributes : [];

    const has = (cls) => attrs.some(a => a?.className === cls);
    const get = (cls) => attrs.find(a => a?.className === cls) || null;

    const aVideo = get("DocumentAttributeVideo");
    const aAudio = get("DocumentAttributeAudio");
    const aFilename = get("DocumentAttributeFilename");

    const fileName = aFilename?.fileName || null;

    if (has("DocumentAttributeSticker")) {
        if (mime.includes("application/x-tgsticker") || mime.includes("application/x-tgs")) return { type: "sticker", ext: "tgs", fileName };
        if (mime.includes("video/")) return { type: "sticker", ext: "webm", fileName };
        return { type: "sticker", ext: "webp", fileName };
    }

    if (has("DocumentAttributeVoice")) {
        return { type: "voice", ext: mime.includes("ogg") ? "ogg" : "mp3", fileName, audio: aAudio };
    }

    if (aAudio) {
        return { type: "audio", ext: mime.includes("ogg") ? "ogg" : "mp3", fileName, audio: aAudio };
    }

    if (aVideo) {
        if (has("DocumentAttributeAnimated")) {
            return { type: "gif", ext: mime.includes("webm") ? "webm" : "mp4", fileName, video: aVideo };
        }
        return { type: "video", ext: mime.includes("webm") ? "webm" : "mp4", fileName, video: aVideo };
    }

    if (mime.startsWith("image/")) {
        const ext = mime.split("/")[1] || "jpg";
        return { type: "image", ext, fileName };
    }

    if (mime === "application/pdf") return { type: "pdf", ext: "pdf", fileName };
    if (mime.startsWith("text/")) return { type: "text", ext: "txt", fileName };

    if (mime.includes("zip")) return { type: "archive", ext: "zip", fileName };
    if (mime.includes("rar")) return { type: "archive", ext: "rar", fileName };
    if (mime.includes("7z")) return { type: "archive", ext: "7z", fileName };

    if (mime === "application/x-tgstoryboard") return { type: "tg_storyboard", ext: "jpg", fileName };
    if (mime === "application/x-tgstoryboardmap") return { type: "tg_storyboardmap", ext: "bin", fileName };
    if (mime === "application/x-mpegurl") return { type: "hls", ext: "m3u8", fileName };

    return { type: "document", ext: null, fileName };
}

function getDocumentMeta(msg) {
    const media = msg?.media;
    if (!media || media.className !== "MessageMediaDocument") return null;

    const doc = media.document;
    if (!doc) return null;

    const mime = (doc.mimeType || "").toLowerCase();
    const size = intToNumber(doc.size);

    let name = null;
    const attrs = Array.isArray(doc.attributes) ? doc.attributes : [];
    for (const a of attrs) {
        if (a?.className === "DocumentAttributeFilename" && a.fileName) {
            name = a.fileName;
            break;
        }
    }

    const classified = classifyDocument(doc);

    return {
        mime,
        size,
        name,
        realType: classified.type,
        extHint: classified.ext,
        document: doc,
        video: classified.video || null,
        audio: classified.audio || null,
    };
}

function photoSizeToBytes(s) {
    if (!s) return null;

    // PhotoSize: size
    if (typeof s.size === "number") return s.size;

    // PhotoSizeProgressive: sizes[]
    if (Array.isArray(s.sizes) && s.sizes.length) {
        const max = Math.max(...s.sizes.filter(n => typeof n === "number" && n > 0));
        return Number.isFinite(max) ? max : null;
    }

    return null;
}

function getPhotoSizeBytes(photo) {
    const sizes = Array.isArray(photo?.sizes) ? photo.sizes : [];
    let best = null;
    let bestBytes = null;

    for (const s of sizes) {
        const b = photoSizeToBytes(s);
        if (typeof b === "number" && b > 0) {
            if (bestBytes == null || b > bestBytes) {
                bestBytes = b;
                best = s;
            }
        }
    }
    return { bytes: bestBytes, bestSize: best };
}

function getMediaMeta(msg) {
    const media = msg?.media || null;
    const type = getMessageType(msg);

    if (!media) {
        return { type, hasMedia: false, size: null, mime: null, name: null, downloadTarget: null };
    }

    const docMeta = getDocumentMeta(msg);
    if (docMeta) {
        return {
            type: docMeta.realType || "document",
            hasMedia: true,
            size: docMeta.size,
            mime: docMeta.mime || null,
            name: docMeta.name || null,
            extHint: docMeta.extHint || null,
            downloadTarget: docMeta.document,
        };
    }

    if (media.className === "MessageMediaPhoto" && media.photo) {
        const { bytes } = getPhotoSizeBytes(media.photo);
        return {
            type: "photo",
            hasMedia: true,
            size: typeof bytes === "number" ? bytes : null,
            mime: "image/jpeg",
            name: null,
            downloadTarget: media.photo,
        };
    }

    return {
        type,
        hasMedia: true,
        size: null,
        mime: null,
        name: null,
        downloadTarget: null, // prevents bad downloads
    };
}

// ======================
// Download utilities
// ======================

function isBadTelegramFilename(name) {
    if (!name) return true;
    const s = String(name).trim();
    if (!s) return true;
    if (s.startsWith("mtproto:")) return true;
    if (s === ".sb.jpg") return true;
    if (!s.includes(".") && s.length < 3) return true;
    return false;
}

function extFromMime(mime) {
    mime = (mime || "").toLowerCase();
    if (mime === "image/jpeg") return "jpg";
    if (mime === "image/png") return "png";
    if (mime === "video/mp4") return "mp4";
    if (mime === "audio/ogg") return "ogg";
    if (mime === "application/pdf") return "pdf";
    if (mime === "application/x-tgstoryboard") return "jpg";
    if (mime === "application/x-mpegurl") return "m3u8";
    return "bin";
}

function inferFilename(meta, msgId) {
    if (meta?.name && !isBadTelegramFilename(meta.name)) return meta.name;

    const ext = meta?.extHint || extFromMime(meta?.mime);

    if (meta?.type === "photo") return `photo_${msgId}.jpg`;
    if (meta?.type === "video") return `video_${msgId}.${ext || "mp4"}`;
    if (meta?.type === "gif") return `gif_${msgId}.${ext || "mp4"}`;
    if (meta?.type === "audio") return `audio_${msgId}.${ext || "mp3"}`;
    if (meta?.type === "voice") return `voice_${msgId}.${ext || "ogg"}`;
    if (meta?.type === "sticker") return `sticker_${msgId}.${ext || "webp"}`;
    if (meta?.type === "pdf") return `document_${msgId}.pdf`;
    if (meta?.type === "archive") return `archive_${msgId}.${ext || "zip"}`;
    if (meta?.type === "image") return `image_${msgId}.${ext || "jpg"}`;

    if (meta?.type === "document") return `file_${msgId}.${ext || "bin"}`;
    return `media_${msgId}.${ext || "bin"}`;
}

function isDownloadSupportedBySize(meta) {
    if (!meta?.hasMedia) return { ok: false, reason: "No media in this message." };
    if (!meta?.downloadTarget) return { ok: false, reason: "This message type is not downloadable." };
    if (meta.type === "photo" && meta.size == null) return { ok: true, reason: null };
    if (meta.size == null) return { ok: false, reason: "Unknown file size." };
    if (meta.size > MAX_DL_BYTES) return { ok: false, reason: `More than ${MAX_DL}MB.` };
    return { ok: true, reason: null };
}

// ======================
// Telegram: client lifecycle + entity resolve
// ======================

let clientPromise = null;
async function getClient() {
    if (clientPromise) return clientPromise;
    clientPromise = (async () => {
        const client = new TelegramClient(
            new StringSession(SESSION),
            API_ID,
            API_HASH,
            { connectionRetries: 5 }
        );
        try {
            await client.connect();
            await client.getMe();
            console.log("✅ Telegram connected & ready.");
            return client;
        } catch (e) {
            clientPromise = null;
            try { await client.disconnect(); } catch { }
            throw e;
        }
    })();
    return clientPromise;
}

async function resolvePublicChannel(client, username) {
    const entity = await client.getEntity(username);

    const cls = entity?.className || "";
    if (!cls.includes("Channel")) {
        const err = new Error(`NOT_A_CHANNEL:${cls}`);
        err.code = "NOT_A_CHANNEL";
        throw err;
    }
    if (!entity.username) {
        const err = new Error("NOT_PUBLIC");
        err.code = "NOT_PUBLIC";
        throw err;
    }
    return entity;
}

// ======================
// Routes
// ======================

app.get("/api/channel", async (req, res) => {
    const username = normalizeUsername(req.query.username);
    if (!username) return res.status(400).json({ ok: false, error: "Missing username" });

    try {
        const client = await getClient();

        let entity;
        try {
            entity = await resolvePublicChannel(client, username);
        } catch (e) {
            if (String(e?.message || "").startsWith("NOT_A_CHANNEL")) {
                const type = (e.message.split(":")[1] || "").trim();
                return res.status(400).json({ ok: false, error: `Not a channel (type=${type})` });
            }
            if (e?.code === "NOT_PUBLIC") {
                return res.status(400).json({ ok: false, error: "Channel is not public (no username)" });
            }
            return res.status(404).json({ ok: false, error: "Username not found or not public" });
        }

        const wanted = 40;
        const scanLimit = 60;
        const messages = [];

        for await (const msg of client.iterMessages(entity, { limit: scanLimit })) {
            const text = (msg.message || "").trim();
            if (!text && !msg.media) continue;

            const meta = getMediaMeta(msg);
            if (JUNK_TYPES.has(meta.type)) continue;

            const dl = isDownloadSupportedBySize(meta);
            const fileName = meta.downloadTarget
                ? ((meta.name && !isBadTelegramFilename(meta.name)) ? meta.name : inferFilename(meta, msg.id))
                : null;

            messages.push({
                id: msg.id,
                date: toISO(msg.date),
                text,
                type: meta.type,
                views: typeof msg.views === "number" ? msg.views : intToNumber(msg.views),
                fileSize: typeof meta.size === "number" ? meta.size : null,
                fileName,
                mime: meta.mime || null,
                download: dl.ok
                    ? { ok: true, url: `/download/${encodeURIComponent(entity.username)}/${msg.id}/${encodeURIComponent(inferFilename(meta, msg.id))}` }
                    : { ok: false, reason: dl.reason },
                entities: Array.isArray(msg.entities)
                    ? msg.entities
                        .filter(e =>
                            e && (
                                e.className === "MessageEntityItalic" ||
                                e.className === "MessageEntityUnderline" ||
                                e.className === "MessageEntityStrike" ||
                                e.className === "MessageEntityTextUrl" ||
                                e.className === "MessageEntityUrl"
                            )
                        )
                        .map(e => ({
                            t: e.className,
                            o: e.offset,
                            l: e.length,
                            url: e.url || null,
                            lang: e.language || null,
                        }))
                    : [],
            });

            if (messages.length >= wanted) break;
        }

        return res.json({
            ok: true,
            channel: entity.username,
            messages,
        });
    } catch (e) {
        console.error("API_ERROR:", e);
        return res.status(500).json({ ok: false, error: "Internal server error" });
    }
});

app.get("/download/:channel/:msgId/:filename", async (req, res) => {
    const channel = normalizeUsername(req.params.channel);
    const msgId = Number(req.params.msgId);

    if (!channel || !Number.isFinite(msgId)) return res.status(400).send("Bad request");

    try {
        const client = await getClient();
        const entity = await resolvePublicChannel(client, channel);

        const result = await client.getMessages(entity, { ids: [msgId] });
        const msg = Array.isArray(result) ? result[0] : result;
        if (!msg) return res.status(404).send("Message not found");

        const meta = getMediaMeta(msg);
        if (JUNK_TYPES.has(meta.type)) return res.status(404).send("Not found");

        const dl = isDownloadSupportedBySize(meta);
        if (!dl.ok) return res.status(400).send(dl.reason);

        if (typeof meta.size === "number" && meta.size > MAX_DL_BYTES) {
            return res.status(413).send(`More than ${MAX_DL}MB.`);
        }

        const filename = sanitizeHeaderFilename(inferFilename(meta, msgId));
        res.setHeader("Content-Disposition", contentDispositionHeader(filename));
        res.setHeader("Content-Type", meta.mime || "application/octet-stream");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "no-store");

        const b = await client.downloadMedia(msg, { workers: 1 });
        if (!b) return res.status(500).send("Download failed");

        const out = Buffer.isBuffer(b) ? b : Buffer.from(b);

        if (out.length > MAX_DL_BYTES) {
            return res.status(413).send(`More than ${MAX_DL}MB.`);
        }

        res.setHeader("Content-Length", String(out.length));
        return res.end(out);
    } catch (e) {
        console.error("DOWNLOAD_ERROR:", e);
        return res.status(500).send(`Download error: ${e?.message || String(e)}`);
    }
});

// ======================
// Boot / Export
// ======================

if (require.main === module) {
    app.listen(PORT, () => console.log(`✅ Running on http://localhost:${PORT}`));
}
module.exports = app;
