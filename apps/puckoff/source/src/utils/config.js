/**
 * Central Configuration
 * Single source of truth for environment variables and game constants
 */

// Server URL - Prioritize Environment Variable, fallback to Render URL or localhost
// Recovery note: the shipped bundle (main.34875941.js) was built from the
// e556a36c source recovered from its deleted sourcemap, with exactly one
// change — the production SERVER_URL fallback below was repointed from
// https://api.puckoff.tech to the Oracle VPS sslip origin. The
// REACT_APP_SERVER_URL override from the CRA build is kept working via
// VITE_SERVER_URL (and a window global) for parity.
const SERVER_URL =
    (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_SERVER_URL) ||
    (typeof window !== 'undefined' && window.__PUCKOFF_SERVER_URL) ||
    (import.meta.env?.PROD
        ? 'https://147-224-158-118.sslip.io'
        : 'http://localhost:3002');

// Region Definitions
export const REGIONS = [
    { id: 'us-east', name: '🇺🇸 US East', url: SERVER_URL }, // Currently pointing to same for demo
    { id: 'eu-west', name: '🇪🇺 EU West', url: 'https://api-eu.puckoff.tech' },
    { id: 'asia', name: '🇯🇵 Tokyo', url: 'https://api-as.puckoff.tech' }
];

export const CONFIG = {
    SERVER_URL,
    REGIONS,

    // Connection Settings
    CONNECTION: {
        RECONNECTION_ATTEMPTS: 5,
        RECONNECTION_DELAY: 1000,
        TIMEOUT: 10000
    },

    // Game Client Settings
    CLIENT: {
        VERSION: '0.9.0',
        MAX_NAME_LENGTH: 16,
        DEBUG_MODE: !import.meta.env?.PROD
    },

    // Storage Keys for Persistence
    STORAGE_KEYS: {
        PLAYER_ID: 'pba_player_id',
        ROOM_CODE: 'pba_room_code',
        PLAYER_NAME: 'pba_player_name',
        PLAYER_COLOR: 'pba_player_color'
    }
};

export default CONFIG;
