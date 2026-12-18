// Profile / inventory state helpers.
//
// Recovery note: these keep the shipped client's data shapes and command
// objects ({ _type: 'increment' | 'arrayUnion' | 'arrayRemove' }), but make the
// local merge safe. The shipped code did `{ ...DEFAULT_INVENTORY, ...user }`
// and `{ ...prev, ...updates }`, so an old profile with a partial `stats`
// object left fields undefined (Math.max(undefined, n) -> NaN), and command
// objects leaked into local state ([object Object] in the UI, `.includes`
// crashes on arrays).

// Command constructors used by the inventory API.
export const increment = (value) => ({ _type: 'increment', value });
export const arrayUnion = (value) => ({ _type: 'arrayUnion', value });
export const arrayRemove = (value) => ({ _type: 'arrayRemove', value });

// Merge a server/legacy profile payload over the current defaults.
// - nested objects (stats) are merged key by key instead of replaced
// - non-array values never replace a default array (and vice versa)
export function mergeProfile(base, incoming) {
    const merged = { ...base };
    if (!incoming || typeof incoming !== 'object') return merged;

    for (const [key, value] of Object.entries(incoming)) {
        if (value === undefined) continue;
        const baseValue = base[key];

        if (Array.isArray(baseValue)) {
            if (Array.isArray(value)) merged[key] = value;
            continue;
        }
        if (baseValue && typeof baseValue === 'object') {
            if (value && typeof value === 'object' && !Array.isArray(value)) {
                merged[key] = { ...baseValue, ...value };
            }
            continue;
        }
        merged[key] = value;
    }
    return merged;
}

function getPath(obj, path) {
    return path.reduce((value, part) => (value == null ? undefined : value[part]), obj);
}

function setPath(obj, path, value) {
    const [head, ...rest] = path;
    const base = obj && typeof obj === 'object' ? obj : {};
    if (rest.length === 0) return { ...base, [head]: value };
    const child = base[head] && typeof base[head] === 'object' ? base[head] : {};
    return { ...base, [head]: setPath(child, rest, value) };
}

function resolveCommand(current, value) {
    if (!value || typeof value !== 'object' || !value._type) return value;
    switch (value._type) {
        case 'increment':
            return (Number(current) || 0) + (Number(value.value) || 0);
        case 'arrayUnion': {
            const list = Array.isArray(current) ? current : [];
            return list.includes(value.value) ? list : [...list, value.value];
        }
        case 'arrayRemove': {
            const list = Array.isArray(current) ? current : [];
            return list.filter((item) => item !== value.value);
        }
        default:
            return value;
    }
}

// Apply a saveInventory() payload to local state without mutating `prev`.
// Command objects are resolved, and dotted keys ('stats.wins') update the
// nested field instead of creating a literal "stats.wins" property.
export function applyInventoryUpdates(prev, updates) {
    if (!prev || typeof prev !== 'object' || !updates || typeof updates !== 'object') {
        return prev;
    }
    let next = prev;
    for (const [key, value] of Object.entries(updates)) {
        const path = key.split('.');
        next = setPath(next, path, resolveCommand(getPath(next, path), value));
    }
    return next;
}
