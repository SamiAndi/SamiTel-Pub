const main = document.getElementById("main");
const statusEl = document.getElementById("status");
const usernameEl = document.getElementById("username");
const btnJoin = document.getElementById("btnJoin");
const btnDark = document.getElementById("btnDark");
const btnScroll = document.getElementById("btnScroll");
const channelsBox = document.getElementById("channelsBox");

const LS_KEY = "joined-channels-v1";
const ACTIVE_KEY = "active-channel-v1";

// ======================
// Helpers: normalization / ui
// ======================

function normalizeUsername(u) {
    if (!u) return "";
    u = String(u).trim();
    if (u.startsWith("@")) u = u.slice(1);
    u = u.replace(/^https?:\/\/t\.me\//i, "");
    u = u.replace(/^t\.me\//i, "");
    return u.trim();
}

function setStatus(text) {
    statusEl.textContent = text || "";
}

function scrollDown() {
    window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
}
btnScroll.addEventListener("click", scrollDown);

btnDark.addEventListener("click", () => {
    document.documentElement.classList.toggle("dark-mode");
    localStorage.setItem("dark-mode", document.documentElement.classList.contains("dark-mode"));
});

// ======================
// Helpers: safe html / links
// ======================

function escapeHtml(s) {
    return String(s ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

function safeHref(url) {
    const u = String(url || "").trim();
    if (/^https?:\/\//i.test(u)) return u;
    return null;
}

// ======================
// Entities -> HTML rendering
// ======================

function entityTagOpen(e, textChunk) {
    const t = e.t;

    if (t === "MessageEntityItalic") return "<i>";
    if (t === "MessageEntityUnderline") return "<u>";
    if (t === "MessageEntityStrike") return "<s>";
    if (t === "MessageEntityTextUrl" && e.url) {
        const href = safeHref(e.url);
        if (href) return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" style="color:#1d69e4;">`;
    }
    if (t === "MessageEntityUrl") {
        const raw = String(textChunk || "");
        const href = raw.startsWith("http") ? raw : `https://${raw}`;
        const safe = safeHref(href);
        if (safe) return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer" style="color:#1d69e4;">`;
    }

    return "";
}

function entityTagClose(e) {
    const t = e.t;
    if (t === "MessageEntityItalic") return "</i>";
    if (t === "MessageEntityUnderline") return "</u>";
    if (t === "MessageEntityStrike") return "</s>";
    if (t === "MessageEntityTextUrl" || t === "MessageEntityUrl") return "</a>";
    return "";
}

function buildEntityHtml(text, entities) {
    text = String(text || "");
    entities = Array.isArray(entities) ? entities : [];

    const keep = new Set([
        "MessageEntityItalic",
        "MessageEntityUnderline",
        "MessageEntityStrike",
        "MessageEntityTextUrl",
        "MessageEntityUrl",
    ]);

    entities = entities
        .filter(e => e && keep.has(e.t) && Number.isFinite(e.o) && Number.isFinite(e.l) && e.l > 0)
        .map(e => ({ ...e, start: e.o, end: e.o + e.l }))
        .filter(e => e.start >= 0 && e.end > e.start && e.start <= text.length);

    if (!entities.length) return escapeHtml(text);

    const points = new Set([0, text.length]);
    for (const e of entities) {
        points.add(Math.max(0, Math.min(text.length, e.start)));
        points.add(Math.max(0, Math.min(text.length, e.end)));
    }
    const sorted = Array.from(points).sort((a, b) => a - b);

    let out = "";
    for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i];
        const b = sorted[i + 1];
        if (b <= a) continue;

        const chunk = text.slice(a, b);
        const active = entities.filter(e => e.start <= a && e.end >= b);

        if (!active.length) {
            out += escapeHtml(chunk);
            continue;
        }
        active.sort((x, y) => (y.l - x.l) || (x.start - y.start));
        for (const e of active) {
            out += entityTagOpen(e, chunk);
        }
        out += escapeHtml(chunk);
        for (let k = active.length - 1; k >= 0; k--) {
            out += entityTagClose(active[k]);
        }
    }

    return out;
}

function parseContent(content, entities) {
    const text = String(content ?? "");
    if (!text.trim()) return `<div class="msgText" dir="auto">(no text)</div>`;

    const html = buildEntityHtml(text, entities);
    return `<div class="msgText" dir="auto">${html}</div>`;
}

// ======================
// Date/format utilities
// ======================

function formatPersianDateTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;

    const fmt = new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
    });

    return fmt.format(d);
}

function formatBytes(bytes) {
    if (typeof bytes !== "number") return "";
    return `${Math.ceil(bytes / 1024)} KB`;
}

// ======================
// LocalStorage: channels
// ======================

function loadJoinedChannels() {
    try {
        const raw = localStorage.getItem(LS_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(arr)) return [];
        return arr.map(normalizeUsername).filter(Boolean);
    } catch {
        return [];
    }
}

function saveJoinedChannels(list) {
    const uniq = Array.from(new Set(list.map(normalizeUsername).filter(Boolean)));
    localStorage.setItem(LS_KEY, JSON.stringify(uniq));
    return uniq;
}

function addJoinedChannel(username) {
    const list = loadJoinedChannels();
    list.push(username);
    return saveJoinedChannels(list);
}

function removeJoinedChannel(username) {
    const u = normalizeUsername(username);
    const list = loadJoinedChannels().filter(x => x !== u);
    return saveJoinedChannels(list);
}

function setActiveChannel(u) {
    localStorage.setItem(ACTIVE_KEY, normalizeUsername(u || ""));
}

function getActiveChannel() {
    return normalizeUsername(localStorage.getItem(ACTIVE_KEY) || "");
}

// ======================
// UI: channel chips + messages
// ======================

function renderJoinedChannels(activeUsername = null) {
    const list = loadJoinedChannels();
    const active = normalizeUsername(activeUsername || "");

    if (list.length === 0) {
        channelsBox.innerHTML = "";
        return;
    }

    const chipsHtml = list.map(u => {
        const isActive = (u === active);
        return `
          <div class="chip ${isActive ? "active" : ""}" data-open="${escapeHtml(u)}" title="Open">
            <span class="chipName">@${escapeHtml(u)}</span>
            <span class="chipX" data-remove="${escapeHtml(u)}" title="Remove">×</span>
          </div>
        `;
    }).join("");

    channelsBox.innerHTML = `
      <div class="box">
        <div class="chipsWrap">${chipsHtml}</div>
      </div>
    `;

    channelsBox.querySelectorAll("[data-open]").forEach(el => {
        el.addEventListener("click", (ev) => {
            if (ev.target && ev.target.hasAttribute("data-remove")) return;
            const u = el.getAttribute("data-open");
            openChannel(u);
        });
    });

    channelsBox.querySelectorAll("[data-remove]").forEach(x => {
        x.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const u = x.getAttribute("data-remove");
            removeJoinedChannel(u);

            const currentActive = getActiveChannel();
            if (currentActive === normalizeUsername(u)) {
                setActiveChannel("");
                main.innerHTML = "";
            }
            renderJoinedChannels(getActiveChannel() || null);
        });
    });
}

function clearMessages() {
    main.innerHTML = "";
}

function renderMessages(payload) {
    clearMessages();

    for (const m of payload.messages) {
        const badges = [];
        badges.push(`<span class="badge">type: ${escapeHtml(m.type)}</span>`);

        if (m.fileName) badges.push(`<span class="badge">file: ${escapeHtml(m.fileName)}</span>`);
        if (typeof m.fileSize === "number") {
            badges.push(`<span class="badge">${escapeHtml(formatBytes(m.fileSize))}</span>`);
        }

        if (m.download?.ok) {
            badges.push(`<a class="badge" href="${m.download.url}">download</a>`);
        } else if (m.download?.ok === false && m.download.reason) {
            badges.push(`<span class="badge">${escapeHtml(m.download.reason)}</span>`);
        }

        const box = document.createElement("div");
        box.className = "box";
        box.innerHTML = `
          <div class="content">${parseContent(m.text, m.entities)}</div>
          <div class="badges">${badges.join("")}</div>
          <div dir="rtl" class="time">
            ${typeof m.views === "number" ? `👁 ${escapeHtml(m.views.toLocaleString("fa-IR"))} • ` : ""}
            ${escapeHtml(formatPersianDateTime(m.date))}
          </div>
        `;
        main.appendChild(box);
    }
}

// ======================
// API calls
// ======================

async function fetchChannel(username) {
    const resp = await fetch(`/api/channel?username=${encodeURIComponent(username)}`);
    const json = await resp.json().catch(() => null);
    if (!resp.ok || !json || !json.ok) {
        const msg = (json && json.error) ? json.error : "Error loading channel.";
        throw new Error(msg);
    }
    return json;
}

async function openChannel(username) {
    const u = normalizeUsername(username);
    if (!u) return;

    setStatus("");
    btnJoin.disabled = true;

    try {
        setStatus("Loading…");
        const data = await fetchChannel(u);

        setActiveChannel(data.channel);
        renderJoinedChannels(data.channel);

        setStatus("");
        renderMessages(data);
    } catch (e) {
        clearMessages();
        setStatus(e.message || "Error.");
    } finally {
        btnJoin.disabled = false;
    }
}

async function joinChannel() {
    const u = normalizeUsername(usernameEl.value);
    if (!u) {
        setStatus("Enter a public channel username.");
        return;
    }

    btnJoin.disabled = true;

    try {
        setStatus("Joining…");
        const data = await fetchChannel(u);

        addJoinedChannel(data.channel);
        setActiveChannel(data.channel);

        renderJoinedChannels(data.channel);
        setStatus("");
        renderMessages(data);

        usernameEl.value = "";
    } catch (e) {
        setStatus(e.message || "Join failed.");
    } finally {
        btnJoin.disabled = false;
    }
}

// ======================
// Events
// ======================

btnJoin.addEventListener("click", joinChannel);
usernameEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") joinChannel();
});

// ======================
// Boot
// ======================

(function init() {
    setStatus("");
    setActiveChannel("");
    renderJoinedChannels(null);
})();
