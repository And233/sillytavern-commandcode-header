import test from 'node:test';
import assert from 'node:assert/strict';
import { parse as yamlParse, stringify as yamlStringify } from 'yaml';
import {
    CHAT_METADATA_KEY,
    SESSION_HEADER,
    createHeaderApplier,
    createSessionStore,
    generateSessionId,
    isValidSessionId,
    parseCustomHeaders,
    withSessionHeader,
} from '../commandcode-session.js';

const yamlLib = { parse: yamlParse, stringify: yamlStringify };
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function createChats() {
    const metas = { 'chat-a': {}, 'chat-b': {} };
    const state = { current: 'chat-a', metaSaves: 0 };
    const context = {
        get chatId() { return state.current; },
        get chatMetadata() { return metas[state.current]; },
        saveMetadataDebounced() { state.metaSaves++; },
    };
    return { context, metas, state, use(chatId) { state.current = chatId; } };
}

function createStore(settings, chats) {
    let sequence = 0;
    let settingSaves = 0;
    const store = createSessionStore({
        getSettings: () => settings,
        getContext: () => chats.context,
        saveSettings: () => { settingSaves++; },
        generateId: () => `session-test-${String(++sequence).padStart(4, '0')}`,
    });
    return { store, getSettingSaves: () => settingSaves };
}

function createApplier(settings, store) {
    const warnings = [];
    const apply = createHeaderApplier({
        getSettings: () => settings,
        sessions: store,
        yamlLib,
        warn: (...args) => warnings.push(args.map(String).join(' ')),
    });
    return { apply, warnings };
}

test('generateSessionId 生成合法的 UUID v4', () => {
    for (let i = 0; i < 50; i++) {
        const id = generateSessionId();
        assert.match(id, UUID_V4);
        assert.equal(isValidSessionId(id), true);
    }
    const fixed = generateSessionId({ getRandomValues: (bytes) => bytes.fill(0xff) });
    assert.equal(fixed, 'ffffffff-ffff-4fff-bfff-ffffffffffff');
});

test('isValidSessionId 遵循 1–256 个可打印 ASCII、首尾非空白的约束', () => {
    assert.equal(isValidSessionId('a'), true);
    assert.equal(isValidSessionId('ses_abc-123'), true);
    assert.equal(isValidSessionId('a b'), true);
    assert.equal(isValidSessionId('a'.repeat(256)), true);
    assert.equal(isValidSessionId('a'.repeat(257)), false);
    assert.equal(isValidSessionId(''), false);
    assert.equal(isValidSessionId(' leading'), false);
    assert.equal(isValidSessionId('trailing '), false);
    assert.equal(isValidSessionId('line\nbreak'), false);
    assert.equal(isValidSessionId('中文'), false);
    assert.equal(isValidSessionId(null), false);
    assert.equal(isValidSessionId(undefined), false);
    assert.equal(isValidSessionId(123), false);
});

test('withSessionHeader 保留自定义头，并大小写不敏感地替换旧的 Session 头', () => {
    const result = withSessionHeader({
        'X-Test': 'keep',
        Authorization: 'Bearer token',
        'commandcode-session-id': 'stale',
        'COMMANDCODE-SESSION-ID': 'also-stale',
    }, 'new-session-id');

    assert.deepEqual(result, {
        'X-Test': 'keep',
        Authorization: 'Bearer token',
        [SESSION_HEADER]: 'new-session-id',
    });
    assert.equal(Object.keys(result).filter((key) => key.toLowerCase() === SESSION_HEADER.toLowerCase()).length, 1);
    assert.deepEqual(withSessionHeader({}, 'x'), { [SESSION_HEADER]: 'x' });
});

test('parseCustomHeaders 支持空值、YAML 映射和映射数组，标量输入会抛错', () => {
    assert.deepEqual(parseCustomHeaders('', yamlLib), {});
    assert.deepEqual(parseCustomHeaders(undefined, yamlLib), {});
    assert.deepEqual(parseCustomHeaders(null, yamlLib), {});
    assert.deepEqual(parseCustomHeaders('{}', yamlLib), {});
    assert.deepEqual(parseCustomHeaders('X-One: a\nX-Two: 2\n', yamlLib), { 'X-One': 'a', 'X-Two': 2 });
    assert.deepEqual(parseCustomHeaders('- X-One: a\n- X-Two: b\n', yamlLib), { 'X-One': 'a', 'X-Two': 'b' });
    assert.throws(() => parseCustomHeaders('just-a-string', yamlLib));
});

test('perChat：同一聊天稳定复用，新聊天自动生成，切回旧聊天恢复旧值', () => {
    const settings = { enabled: true, sessionMode: 'perChat', manualSessionId: '', randomSessionId: '' };
    const chats = createChats();
    const { store } = createStore(settings, chats);

    const first = store.getOrCreate();
    assert.equal(first, 'session-test-0001');
    assert.equal(chats.metas['chat-a'][CHAT_METADATA_KEY], first);
    assert.equal(chats.state.metaSaves, 1);
    assert.equal(store.peek(), first);

    assert.equal(store.getOrCreate(), first);
    assert.equal(chats.state.metaSaves, 1);

    chats.use('chat-b');
    const second = store.getOrCreate();
    assert.equal(second, 'session-test-0002');
    assert.notEqual(second, first);
    assert.equal(chats.metas['chat-b'][CHAT_METADATA_KEY], second);

    chats.use('chat-a');
    assert.equal(store.getOrCreate(), first);
    assert.equal(store.peek(), first);
});

test('perChat：复用已持久化的合法值；没有活动聊天时不生成也不写 metadata', () => {
    const settings = { enabled: true, sessionMode: 'perChat', manualSessionId: '', randomSessionId: '' };
    const chats = createChats();
    chats.metas['chat-a'][CHAT_METADATA_KEY] = 'persisted-session';
    const { store } = createStore(settings, chats);
    assert.equal(store.getOrCreate(), 'persisted-session');
    assert.equal(chats.state.metaSaves, 0);

    chats.use(null);
    assert.equal(store.getOrCreate(), null);
    assert.equal(store.peek(), null);
});

test('manual：只使用合法手动值，不写聊天 metadata', () => {
    const settings = { enabled: true, sessionMode: 'manual', manualSessionId: 'manual-session-01', randomSessionId: '' };
    const chats = createChats();
    const { store, getSettingSaves } = createStore(settings, chats);

    assert.equal(store.getOrCreate(), 'manual-session-01');
    assert.equal(store.peek(), 'manual-session-01');
    assert.deepEqual(chats.metas['chat-a'], {});
    assert.equal(getSettingSaves(), 0);

    settings.manualSessionId = ' invalid-leading-space';
    assert.equal(store.getOrCreate(), null);

    settings.manualSessionId = '';
    assert.equal(store.getOrCreate(), null);
});

test('random：首次使用生成并保存，重复使用不换新，resetRandom 才换新', () => {
    const settings = { enabled: true, sessionMode: 'random', manualSessionId: '', randomSessionId: '' };
    const chats = createChats();
    const { store, getSettingSaves } = createStore(settings, chats);

    assert.equal(store.peek(), null);
    const first = store.getOrCreate();
    assert.equal(first, 'session-test-0001');
    assert.equal(settings.randomSessionId, first);
    assert.equal(getSettingSaves(), 1);
    assert.equal(store.getOrCreate(), first);
    assert.equal(getSettingSaves(), 1);

    const second = store.resetRandom();
    assert.equal(second, 'session-test-0002');
    assert.notEqual(second, first);
    assert.equal(getSettingSaves(), 2);
    assert.equal(store.peek(), second);
});

test('请求注入：停用、非 custom 来源均保持原样', () => {
    const settings = { enabled: false, sessionMode: 'manual', manualSessionId: 'manual-session-01', randomSessionId: '' };
    const chats = createChats();
    const { store } = createStore(settings, chats);
    const { apply } = createApplier(settings, store);

    const disabled = { chat_completion_source: 'custom', custom_include_headers: 'X-Test: keep\n' };
    apply(disabled);
    assert.equal(disabled.custom_include_headers, 'X-Test: keep\n');

    settings.enabled = true;
    const otherSource = { chat_completion_source: 'openai', custom_include_headers: '' };
    apply(otherSource);
    assert.equal(otherSource.custom_include_headers, '');
});

test('请求注入：空 Custom Headers 写入 Session 头，原有头保留且旧 Session 头被替换', () => {
    const settings = { enabled: true, sessionMode: 'manual', manualSessionId: 'manual-session-01', randomSessionId: '' };
    const chats = createChats();
    const { store } = createStore(settings, chats);
    const { apply, warnings } = createApplier(settings, store);

    const empty = { chat_completion_source: 'custom', custom_include_headers: '' };
    apply(empty);
    assert.deepEqual(yamlLib.parse(empty.custom_include_headers), { [SESSION_HEADER]: 'manual-session-01' });

    const existing = {
        chat_completion_source: 'custom',
        custom_include_headers: 'X-Test: keep\nAuthorization: "Bearer token"\ncommandcode-session-id: stale\n',
    };
    apply(existing);
    assert.deepEqual(yamlLib.parse(existing.custom_include_headers), {
        'X-Test': 'keep',
        Authorization: 'Bearer token',
        [SESSION_HEADER]: 'manual-session-01',
    });

    const arrayForm = { chat_completion_source: 'custom', custom_include_headers: '- X-One: a\n- X-Two: b\n' };
    apply(arrayForm);
    assert.deepEqual(yamlLib.parse(arrayForm.custom_include_headers), {
        'X-One': 'a',
        'X-Two': 'b',
        [SESSION_HEADER]: 'manual-session-01',
    });

    assert.deepEqual(warnings, []);
});

test('请求注入：非法 YAML 或无可用 Session ID 时不改写 Custom Headers 并给出警告', () => {
    const settings = { enabled: true, sessionMode: 'manual', manualSessionId: 'manual-session-01', randomSessionId: '' };
    const chats = createChats();
    const { store } = createStore(settings, chats);
    const { apply, warnings } = createApplier(settings, store);

    const malformed = { chat_completion_source: 'custom', custom_include_headers: 'X-Test: [unclosed' };
    apply(malformed);
    assert.equal(malformed.custom_include_headers, 'X-Test: [unclosed');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /保留原值/);

    settings.manualSessionId = '';
    const missing = { chat_completion_source: 'custom', custom_include_headers: 'X-Test: keep\n' };
    apply(missing);
    assert.equal(missing.custom_include_headers, 'X-Test: keep\n');
    assert.equal(warnings.length, 2);
    assert.match(warnings[1], /没有可用的 Session ID/);
});

test('端到端：perChat 下连续请求复用同一个头，新聊天换新头', () => {
    const settings = { enabled: true, sessionMode: 'perChat', manualSessionId: '', randomSessionId: '' };
    const chats = createChats();
    const { store } = createStore(settings, chats);
    const { apply, warnings } = createApplier(settings, store);

    const firstRequest = { chat_completion_source: 'custom', custom_include_headers: '' };
    apply(firstRequest);
    const firstId = yamlLib.parse(firstRequest.custom_include_headers)[SESSION_HEADER];
    assert.equal(firstId, 'session-test-0001');

    const secondRequest = { chat_completion_source: 'custom', custom_include_headers: '' };
    apply(secondRequest);
    assert.equal(yamlLib.parse(secondRequest.custom_include_headers)[SESSION_HEADER], firstId);

    chats.use('chat-b');
    const newChatRequest = { chat_completion_source: 'custom', custom_include_headers: '' };
    apply(newChatRequest);
    const newId = yamlLib.parse(newChatRequest.custom_include_headers)[SESSION_HEADER];
    assert.equal(newId, 'session-test-0002');
    assert.notEqual(newId, firstId);

    chats.use('chat-a');
    const backRequest = { chat_completion_source: 'custom', custom_include_headers: '' };
    apply(backRequest);
    assert.equal(yamlLib.parse(backRequest.custom_include_headers)[SESSION_HEADER], firstId);
    assert.deepEqual(warnings, []);
});
