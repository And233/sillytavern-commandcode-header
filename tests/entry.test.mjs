import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as yamlParse } from 'yaml';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

class Element {
    constructor(id) {
        this.id = id;
        this.style = {};
        this.value = '';
        this.checked = false;
        this.textContent = '';
        this.listeners = {};
    }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    dispatch(type, event = {}) { for (const fn of this.listeners[type] || []) fn({ target: this, ...event }); }
}

test('入口按真实 ST 导出结构加载，并完成设置、切聊天和请求注入', async (t) => {
    // 放在项目 tests 下，使模拟模块能解析项目安装的 yaml 测试依赖。
    const harness = await mkdtemp(path.join(projectRoot, 'tests', '.entry-'));
    const served = path.join(harness, 'scripts', 'extensions', 'third-party', 'commandcode-header');
    t.after(() => rm(harness, { recursive: true, force: true }));

    await mkdir(path.join(harness, 'scripts'), { recursive: true });
    await mkdir(served, { recursive: true });

    // 与真实 ST 一致：script.js 不导出 extension_settings。
    await writeFile(path.join(harness, 'script.js'), [
        "import { EventEmitter } from 'node:events';",
        'class StEventSource extends EventEmitter {',
        '    makeLast(event, listener) { this.removeListener(event, listener); this.on(event, listener); return this; }',
        '}',
        'export const eventSource = new StEventSource();',
        "export const event_types = { CHAT_COMPLETION_SETTINGS_READY: 'chat_completion_settings_ready', CHAT_LOADED: 'chat_loaded', CHAT_CHANGED: 'chat_changed' };",
        'export function saveSettingsDebounced() { globalThis.__settingsSaves++; }',
        '',
    ].join('\n'));
    await writeFile(path.join(harness, 'scripts', 'extensions.js'), [
        'export const extension_settings = {};',
        'export const getContext = () => globalThis.__context;',
        '',
    ].join('\n'));
    await writeFile(path.join(harness, 'lib.js'), [
        "import yaml from 'yaml';",
        'export { yaml };',
        '',
    ].join('\n'));

    for (const name of ['index.js', 'commandcode-session.js', 'manifest.json', 'style.css']) {
        await copyFile(path.join(projectRoot, name), path.join(served, name));
    }

    const ids = ['extensions_settings2', 'ccsh_enabled', 'ccsh_mode', 'ccsh_manual_row', 'ccsh_manual_id', 'ccsh_random_row', 'ccsh_random_new', 'ccsh_query_id', 'ccsh_current_id'];
    const elements = new Map(ids.map((id) => [id, new Element(id)]));
    elements.get('extensions_settings2').insertAdjacentHTML = () => {};
    globalThis.document = { getElementById: (id) => elements.get(id) || null };
    globalThis.jQuery = (fn) => fn();
    globalThis.toastr = { info() {}, warning() {} };
    globalThis.__settingsSaves = 0;

    const metas = { 'chat-a': {}, 'chat-b': {} };
    const chatState = { current: 'chat-a', metaSaves: 0 };
    globalThis.__context = {
        get chatId() { return chatState.current; },
        get chatMetadata() { return metas[chatState.current]; },
        saveMetadataDebounced() { chatState.metaSaves++; },
    };

    const { eventSource, event_types } = await import(pathToFileURL(path.join(harness, 'script.js')).href);
    const { extension_settings } = await import(pathToFileURL(path.join(harness, 'scripts', 'extensions.js')).href);
    await import(pathToFileURL(path.join(served, 'index.js')).href);

    const settings = extension_settings.commandcode_session_header;
    assert.ok(settings, '设置对象已初始化');
    assert.equal(settings.enabled, true);
    assert.equal(settings.sessionMode, 'perChat');
    assert.equal(eventSource.listenerCount(event_types.CHAT_COMPLETION_SETTINGS_READY), 1);
    assert.equal(elements.get('ccsh_enabled').checked, true);

    await eventSource.emit(event_types.CHAT_CHANGED, 'chat-a');
    const firstId = metas['chat-a'].commandcode_session_id;
    assert.match(firstId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.ok(elements.get('ccsh_current_id').textContent.includes(firstId));

    const firstRequest = { chat_completion_source: 'custom', custom_include_headers: 'X-Test: keep\n' };
    await eventSource.emit(event_types.CHAT_COMPLETION_SETTINGS_READY, firstRequest);
    assert.deepEqual(yamlParse(firstRequest.custom_include_headers), { 'X-Test': 'keep', 'CommandCode-Session-Id': firstId });

    chatState.current = 'chat-b';
    await eventSource.emit(event_types.CHAT_CHANGED, 'chat-b');
    const secondId = metas['chat-b'].commandcode_session_id;
    assert.notEqual(secondId, firstId);
    const secondRequest = { chat_completion_source: 'custom', custom_include_headers: '' };
    await eventSource.emit(event_types.CHAT_COMPLETION_SETTINGS_READY, secondRequest);
    assert.equal(yamlParse(secondRequest.custom_include_headers)['CommandCode-Session-Id'], secondId);

    chatState.current = 'chat-a';
    await eventSource.emit(event_types.CHAT_CHANGED, 'chat-a');
    assert.equal(metas['chat-a'].commandcode_session_id, firstId);

    const mode = elements.get('ccsh_mode');
    mode.value = 'random';
    mode.dispatch('change');
    assert.equal(settings.sessionMode, 'random');
    assert.equal(elements.get('ccsh_random_row').style.display, '');
    assert.equal(elements.get('ccsh_manual_row').style.display, 'none');
    const randomFirst = settings.randomSessionId;
    assert.match(randomFirst, /^[0-9a-f-]{36}$/);
    elements.get('ccsh_random_new').dispatch('click');
    assert.notEqual(settings.randomSessionId, randomFirst);

    mode.value = 'manual';
    mode.dispatch('change');
    assert.equal(elements.get('ccsh_manual_row').style.display, '');
    const manualInput = elements.get('ccsh_manual_id');
    manualInput.value = 'manual-session-01';
    manualInput.dispatch('input');
    assert.ok(elements.get('ccsh_current_id').textContent.includes('manual-session-01'));
    const manualRequest = { chat_completion_source: 'custom', custom_include_headers: '' };
    await eventSource.emit(event_types.CHAT_COMPLETION_SETTINGS_READY, manualRequest);
    assert.deepEqual(yamlParse(manualRequest.custom_include_headers), { 'CommandCode-Session-Id': 'manual-session-01' });

    manualInput.value = ' bad';
    manualInput.dispatch('input');
    assert.match(elements.get('ccsh_current_id').textContent, /手动值无效/);
    const invalidRequest = { chat_completion_source: 'custom', custom_include_headers: 'X-Test: keep\n' };
    await eventSource.emit(event_types.CHAT_COMPLETION_SETTINGS_READY, invalidRequest);
    assert.equal(invalidRequest.custom_include_headers, 'X-Test: keep\n');

    manualInput.value = 'manual-session-01';
    manualInput.dispatch('input');
    const enabled = elements.get('ccsh_enabled');
    enabled.checked = false;
    enabled.dispatch('change');
    const disabledRequest = { chat_completion_source: 'custom', custom_include_headers: 'X-Test: keep\n' };
    await eventSource.emit(event_types.CHAT_COMPLETION_SETTINGS_READY, disabledRequest);
    assert.equal(disabledRequest.custom_include_headers, 'X-Test: keep\n');
    assert.match(elements.get('ccsh_current_id').textContent, /已停用/);

    elements.get('ccsh_query_id').dispatch('click');
});
