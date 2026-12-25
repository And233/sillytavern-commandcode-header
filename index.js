import { eventSource, event_types, extension_settings, saveSettingsDebounced } from '../../../../script.js';
import { getContext } from '../../../extensions.js';
import { yaml } from '../../../../lib.js';
import {
    SESSION_HEADER,
    SESSION_MODES,
    createHeaderApplier,
    createSessionStore,
    isValidSessionId,
} from './commandcode-session.js';

const SETTINGS_KEY = 'commandcode_session_header';
const LOG_PREFIX = '[CommandCodeSessionHeader]';

function defaultSettings() {
    return {
        enabled: true,
        sessionMode: 'perChat',
        manualSessionId: '',
        randomSessionId: '',
    };
}

function getSettings() {
    const settings = extension_settings[SETTINGS_KEY] || (extension_settings[SETTINGS_KEY] = {});
    const defaults = defaultSettings();
    for (const key of Object.keys(defaults)) {
        if (settings[key] === undefined) settings[key] = defaults[key];
    }
    if (!SESSION_MODES.includes(settings.sessionMode)) settings.sessionMode = 'perChat';
    return settings;
}

const sessions = createSessionStore({
    getSettings,
    getContext,
    saveSettings: () => saveSettingsDebounced(),
});

const applyHeaders = createHeaderApplier({
    getSettings,
    sessions,
    yamlLib: yaml,
    warn: (...args) => console.warn(LOG_PREFIX, ...args),
});

function onSettingsReady(generateData) {
    try {
        applyHeaders(generateData);
    } catch (error) {
        console.error(`${LOG_PREFIX} 注入 ${SESSION_HEADER} 失败，本次请求保持原样。`, error);
    }
}

eventSource.makeLast(event_types.CHAT_COMPLETION_SETTINGS_READY, onSettingsReady);

const TEMPLATE = `
<div id="ccsh_settings" class="ccsh-settings">
    <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>Command Code Session Header</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
            <label class="checkbox_label">
                <input id="ccsh_enabled" type="checkbox" />
                <span>启用（为 Custom 请求注入 CommandCode-Session-Id）</span>
            </label>

            <label for="ccsh_mode">会话 ID 模式</label>
            <select id="ccsh_mode" class="text_pole">
                <option value="perChat">每个聊天固定（推荐）</option>
                <option value="random">全局随机</option>
                <option value="manual">手动填写</option>
            </select>
            <div id="ccsh_manual_row" style="display:none">
                <label for="ccsh_manual_id">手动 Session ID</label>
                <input id="ccsh_manual_id" class="text_pole" type="text" autocomplete="off" maxlength="256" />
            </div>
            <div id="ccsh_random_row" style="display:none">
                <button id="ccsh_random_new" class="menu_button">随机换新</button>
            </div>
            <button id="ccsh_query_id" class="menu_button">查询当前 Session ID</button>
            <div id="ccsh_current_id" class="ccsh-info"></div>
            <div class="ccsh-hint">同一聊天内复用同一个值，新聊天自动换新；仅对 Chat Completion 的 Custom (OpenAI-compatible) 请求生效。</div>
        </div>
    </div>
</div>
`;

function renderCurrent() {
    const info = document.getElementById('ccsh_current_id');
    if (!info) return;

    const settings = getSettings();
    if (!settings.enabled) {
        info.textContent = `已停用：不会注入 ${SESSION_HEADER}。`;
        return;
    }

    if (settings.sessionMode === 'manual') {
        const value = settings.manualSessionId || '';
        if (!value) {
            info.textContent = '当前 Session ID: (请在手动模式中填写)';
        } else if (isValidSessionId(value)) {
            info.textContent = `当前 Session ID: ${value}`;
        } else {
            info.textContent = '手动值无效：需要 1–256 个可打印 ASCII 字符，首尾不能是空白。';
        }
        return;
    }

    const sessionId = sessions.peek();
    if (sessionId) {
        info.textContent = `当前 Session ID: ${sessionId}`;
    } else {
        info.textContent = settings.sessionMode === 'random'
            ? '当前 Session ID: (首次请求时生成)'
            : '当前 Session ID: (进入聊天或首次请求时生成)';
    }
}

function onChatChanged() {
    const settings = getSettings();
    if (settings.enabled && settings.sessionMode === 'perChat') sessions.getOrCreate();
    renderCurrent();
}

function bindSettings() {
    const settings = getSettings();
    const el = (id) => document.getElementById(id);
    if (!el('ccsh_enabled')) return;

    el('ccsh_enabled').checked = !!settings.enabled;
    el('ccsh_enabled').addEventListener('change', (event) => {
        settings.enabled = event.target.checked;
        saveSettingsDebounced();
        renderCurrent();
    });

    el('ccsh_mode').value = settings.sessionMode;
    const updateMode = () => {
        el('ccsh_manual_row').style.display = settings.sessionMode === 'manual' ? '' : 'none';
        el('ccsh_random_row').style.display = settings.sessionMode === 'random' ? '' : 'none';
        renderCurrent();
    };
    el('ccsh_mode').addEventListener('change', (event) => {
        settings.sessionMode = SESSION_MODES.includes(event.target.value) ? event.target.value : 'perChat';
        saveSettingsDebounced();
        if (settings.enabled && settings.sessionMode === 'random') sessions.getOrCreate();
        updateMode();
    });

    el('ccsh_random_new').addEventListener('click', () => {
        sessions.resetRandom();
        renderCurrent();
    });

    el('ccsh_query_id').addEventListener('click', () => {
        const sessionId = sessions.getOrCreate();
        renderCurrent();
        if (sessionId) {
            toastr.info(`当前 Session ID: ${sessionId}`);
        } else {
            toastr.warning('当前没有可用的 Session ID：请先进入一个聊天，或检查手动值。');
        }
    });

    el('ccsh_manual_id').value = settings.manualSessionId || '';
    el('ccsh_manual_id').addEventListener('input', (event) => {
        settings.manualSessionId = String(event.target.value);
        saveSettingsDebounced();
        renderCurrent();
    });

    updateMode();
}

jQuery(() => {
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!host) {
        console.warn(`${LOG_PREFIX} 未找到扩展设置面板挂载点。`);
        return;
    }
    host.insertAdjacentHTML('beforeend', TEMPLATE);
    bindSettings();
    eventSource.on(event_types.CHAT_LOADED, onChatChanged);
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    renderCurrent();
    console.log(`${LOG_PREFIX} loaded.`);
});
