export const SESSION_HEADER = 'CommandCode-Session-Id';
export const CHAT_METADATA_KEY = 'commandcode_session_id';
export const SESSION_MODES = Object.freeze(['perChat', 'random', 'manual']);

// Command Code 接受 1–256 个可打印 ASCII 字符，首尾不能是空白。
const SESSION_ID_PATTERN = /^[\x21-\x7e](?:[\x20-\x7e]{0,254}[\x21-\x7e])?$/;

export function isValidSessionId(value) {
    return typeof value === 'string' && SESSION_ID_PATTERN.test(value);
}

/** 生成 RFC 4122 版本 4 UUID；getRandomValues 在非 HTTPS 的局域网页面也可用。 */
export function generateSessionId(cryptoSource = globalThis.crypto) {
    const bytes = new Uint8Array(16);
    cryptoSource.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * 解析 Custom Headers 的 YAML。服务端 mergeObjectWithYaml 接受映射或映射数组，
 * 这里整理成单个对象，再覆盖 Session ID 并写回。无法解析时抛出异常，由调用方保留原值。
 */
export function parseCustomHeaders(text, yamlLib) {
    if (text === undefined || text === null || text === '') return {};
    const parsed = yamlLib.parse(text);
    if (parsed === null || parsed === undefined) return {};
    if (Array.isArray(parsed)) {
        const headers = {};
        for (const item of parsed) {
            if (item && typeof item === 'object' && !Array.isArray(item)) Object.assign(headers, item);
        }
        return headers;
    }
    if (typeof parsed === 'object') return { ...parsed };
    throw new Error('Custom Headers 必须是 YAML 映射或映射数组。');
}

export function withSessionHeader(headers, sessionId) {
    const result = {};
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() !== SESSION_HEADER.toLowerCase()) result[key] = value;
    }
    result[SESSION_HEADER] = sessionId;
    return result;
}

export function createSessionStore({ getSettings, getContext, saveSettings, generateId = generateSessionId }) {
    function readStoredPerChatId() {
        const context = getContext();
        const meta = context?.chatMetadata;
        if (!meta || typeof meta !== 'object' || !context?.chatId) return null;
        return isValidSessionId(meta[CHAT_METADATA_KEY]) ? meta[CHAT_METADATA_KEY] : null;
    }

    function getOrCreate() {
        const settings = getSettings();

        if (settings.sessionMode === 'manual') {
            return isValidSessionId(settings.manualSessionId) ? settings.manualSessionId : null;
        }

        if (settings.sessionMode === 'random') {
            if (!isValidSessionId(settings.randomSessionId)) {
                settings.randomSessionId = generateId();
                saveSettings();
            }
            return settings.randomSessionId;
        }

        const context = getContext();
        const meta = context?.chatMetadata;
        if (!meta || typeof meta !== 'object' || !context?.chatId) return null;

        if (isValidSessionId(meta[CHAT_METADATA_KEY])) return meta[CHAT_METADATA_KEY];

        const sessionId = generateId();
        meta[CHAT_METADATA_KEY] = sessionId;
        if (typeof context.saveMetadataDebounced === 'function') context.saveMetadataDebounced();
        return sessionId;
    }

    function peek() {
        const settings = getSettings();
        if (settings.sessionMode === 'manual') {
            return isValidSessionId(settings.manualSessionId) ? settings.manualSessionId : null;
        }
        if (settings.sessionMode === 'random') {
            return isValidSessionId(settings.randomSessionId) ? settings.randomSessionId : null;
        }
        return readStoredPerChatId();
    }

    function resetRandom() {
        const settings = getSettings();
        settings.randomSessionId = generateId();
        saveSettings();
        return settings.randomSessionId;
    }

    return { getOrCreate, peek, resetRandom };
}

export function createHeaderApplier({ getSettings, sessions, yamlLib, warn = () => {} }) {
    return function applySessionHeader(generateData) {
        if (!generateData || typeof generateData !== 'object') return;
        if (!getSettings().enabled) return;
        if (generateData.chat_completion_source !== 'custom') return;

        const sessionId = sessions.getOrCreate();
        if (!sessionId) {
            warn(`没有可用的 Session ID（检查当前聊天或手动值），本次请求未注入 ${SESSION_HEADER}。`);
            return;
        }

        let headers;
        try {
            headers = parseCustomHeaders(generateData.custom_include_headers, yamlLib);
        } catch (error) {
            warn('Custom Headers 不是合法的 YAML 映射，保留原值，本次请求未注入 Session ID。', error);
            return;
        }

        generateData.custom_include_headers = yamlLib.stringify(withSessionHeader(headers, sessionId));
    };
}
