export const MAIN_CATS = ["All", "AI", "Tech", "Code", "Music", "Culture", "Pets", "Satisfying", "Dance", "Gaming", "Comedy"];

export const FALLBACK = [
  { id: "yt_M7lc1UVf-VE", sourceId: "M7lc1UVf-VE", source: "YouTube", title: "YouTube player demo", category: "Tech", duration: "1:00", thumb: "https://i.ytimg.com/vi/M7lc1UVf-VE/hqdefault.jpg" },
  { id: "yt_jNQXAC9IVRw", sourceId: "jNQXAC9IVRw", source: "YouTube", title: "Me at the zoo", category: "Culture", duration: "0:19", thumb: "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg" },
  { id: "yt_9bZkp7q19f0", sourceId: "9bZkp7q19f0", source: "YouTube", title: "Gangnam Style", category: "Music", duration: "4:12", thumb: "https://i.ytimg.com/vi/9bZkp7q19f0/hqdefault.jpg" },
  { id: "yt_kJQP7kiw5Fk", sourceId: "kJQP7kiw5Fk", source: "YouTube", title: "Despacito", category: "Music", duration: "4:41", thumb: "https://i.ytimg.com/vi/kJQP7kiw5Fk/hqdefault.jpg" },
  { id: "yt_L_jWHffIx5E", sourceId: "L_jWHffIx5E", source: "YouTube", title: "Smells Like Teen Spirit", category: "Music", duration: "4:38", thumb: "https://i.ytimg.com/vi/L_jWHffIx5E/hqdefault.jpg" },
  { id: "yt_fJ9rUzIMcZQ", sourceId: "fJ9rUzIMcZQ", source: "YouTube", title: "Bohemian Rhapsody", category: "Music", duration: "5:59", thumb: "https://i.ytimg.com/vi/fJ9rUzIMcZQ/hqdefault.jpg" },
  { id: "yt_dQw4w9WgXcQ", sourceId: "dQw4w9WgXcQ", source: "YouTube", title: "Never Gonna Give You Up", category: "Comedy", duration: "3:33", thumb: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" },
  { id: "yt_hTWKbfoikeg", sourceId: "hTWKbfoikeg", source: "YouTube", title: "Nirvana — live", category: "Music", duration: "4:00", thumb: "https://i.ytimg.com/vi/hTWKbfoikeg/hqdefault.jpg" },
  { id: "yt_C0DPdy98e4c", sourceId: "C0DPdy98e4c", source: "YouTube", title: "Test card", category: "Tech", duration: "0:10", thumb: "https://i.ytimg.com/vi/C0DPdy98e4c/hqdefault.jpg" },
  { id: "yt_aqz-KE-bpKQ", sourceId: "aqz-KE-bpKQ", source: "YouTube", title: "Big Buck Bunny", category: "Comedy", duration: "9:56", thumb: "https://i.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg" },
];

export function createRoom(queue = []) {
  return { v: 1, queue, index: 0, playing: false, updatedAt: 0 };
}

export function applyAction(state, action, now) {
  const next = { v: 1, queue: state.queue.slice(), index: state.index, playing: state.playing, updatedAt: now };
  if (action.type === "play") next.playing = true;
  else if (action.type === "pause") next.playing = false;
  else if (action.type === "index") {
    const i = Number(action.index);
    if (!Number.isInteger(i) || i < 0 || i >= next.queue.length) return state;
    next.index = i;
    next.playing = true;
  } else if (action.type === "enqueue") {
    if (!action.item?.id) return state;
    if (!next.queue.some((v) => v.id === action.item.id)) next.queue.push(action.item);
  } else if (action.type === "queue") {
    if (!Array.isArray(action.queue) || !action.queue.length) return state;
    next.queue = action.queue.slice(0, 40);
    next.index = Math.min(next.index, next.queue.length - 1);
  } else return state;
  return next;
}

export function mergeRemote(local, remote) {
  if (!remote || typeof remote.updatedAt !== "number" || !Array.isArray(remote.queue)) return local;
  if (remote.updatedAt >= (local?.updatedAt || 0)) {
    return {
      v: 1,
      queue: remote.queue.slice(0, 40),
      index: Math.max(0, Math.min(remote.index | 0, Math.max(0, remote.queue.length - 1))),
      playing: Boolean(remote.playing),
      updatedAt: remote.updatedAt,
    };
  }
  return local;
}

export function filterCatalog(catalog, { category = "All", query = "" } = {}) {
  const q = query.trim().toLowerCase();
  return catalog.filter((v) => {
    if (category !== "All" && v.category !== category && !(v.title || "").toLowerCase().includes(category.toLowerCase())) return false;
    if (!q) return true;
    return `${v.title} ${v.category} ${v.source}`.toLowerCase().includes(q);
  });
}

export function embedFor(v) {
  if (v.embed) return v.embed;
  const id = v.sourceId || "";
  if (v.source === "Pornhub" || String(v.id).startsWith("ph_")) return "https://www.pornhub.com/embed/" + id;
  if (v.source === "XNXX" || String(v.id).startsWith("xnxx_")) return "https://www.xnxx.com/embedframe/" + id;
  return "https://www.youtube.com/embed/" + id + "?autoplay=1&rel=0";
}

export function currentItem(state) {
  if (!state.queue.length) return null;
  return state.queue[Math.min(state.index, state.queue.length - 1)] || null;
}
