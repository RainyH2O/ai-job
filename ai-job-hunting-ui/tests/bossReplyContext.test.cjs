const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

const source = {uid: 12, friendSource: 0, encryptBossId: 'boss', encryptJobId: 'job',
    lastMsgId: '105', lastIsSelf: false, gid: 'group', securityId: 'security'};
const message = (mid, text, self = false, body = {}) => ({mid, type: 1,
    from: {uid: self ? 42 : 12}, to: {uid: self ? 12 : 42},
    body: {type: 1, templateId: 1, text, ...body}});

function setup(pages, canReply = () => true) {
    const file = fs.readFileSync(__dirname + '/../src/platform/bossManualReply.ts', 'utf8');
    const compiled = ts.transpileModule(file, {compilerOptions: {module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022, esModuleInterop: true}}).outputText;
    const requests = [], replies = [], saved = [];
    const modules = {
        axios: {get: async (url, config) => {
            requests.push({url, ...config});
            const page = pages[requests.length - 1];
            if (page instanceof Error) throw page;
            return {data: {code: 0, zpData: page}};
        }},
        './bossPlatform': {BossOption: class {
            static buildJobKey() {return 'job';}
            async getBossUserInfoByBossId() {return {bossId: 12};}
            async handlerBossMessage(...args) {replies.push(args); return true;}
        }},
        './aiPower': {AiPower: {updateAskStatus: async () => {}}},
        './utils': {Tools: {window: {_PAGE: {uid: 42}}, getCookieValue: () => ''},
            TampermonkeyApi: {GmGetValue: () => ({}), GmSetValue: (...args) => saved.push(args)}},
        './conversationReplyMode': {isAutomaticReplyEnabled: () => false},
        './manualReply': {...require('../src/platform/manualReply.ts'),
            getLoadedConversations: () => canReply() ? [source] : []},
    };
    const exports = {};
    vm.runInNewContext(compiled, {exports,
        document: {querySelectorAll: () => []},
        require: name => {assert.ok(name in modules, name); return modules[name];}});
    return {run: () => exports.replyToConversation(source), requests, replies, saved};
}

test('manual replies combine incoming messages in order after the last self reply', async () => {
    const state = setup([{messages: [message('105', '何时入职？'), message('103', '工作地点在上海'),
        message('104', '薪资可以谈'), message('102', '您好', true), message('101', '旧问题')], hasMore: false}]);
    assert.equal(await state.run(), 'processed');
    assert.equal(state.replies[0][5], '工作地点在上海\n薪资可以谈\n何时入职？');
    assert.equal(state.replies[0][0].messages[0].mid, '105');
    assert.equal(await state.run(), 'skipped');
    assert.equal(state.replies.length, 1);
});

test('loads earlier pages until a self reply and deduplicates overlapping messages', async () => {
    const state = setup([
        {messages: [message('105', '何时入职？'), message('104', '薪资可以谈')], hasMore: true, minMsgId: '104'},
        {messages: [message('104', '薪资可以谈'), message('103', '工作地点在上海'), message('102', '您好', true)], hasMore: true, minMsgId: '102'},
    ]);
    assert.equal(await state.run(), 'processed');
    assert.equal(state.replies[0][5], '工作地点在上海\n薪资可以谈\n何时入职？');
    assert.equal(state.requests.length, 2);
    assert.match(state.requests[0].url, /\/geek\/historyMsg$/);
    assert.equal(state.requests[0].params.bossId, 'boss');
    assert.equal(state.requests[0].params.securityId, 'security');
    assert.equal(state.requests[0].params.gid, 'group');
    assert.equal(state.requests[1].params.maxMsgId, '104');
});

test('uses all incoming messages when the conversation has no self reply', async () => {
    const state = setup([{messages: [message('105', '何时入职？'), message('103', '您好')], hasMore: false}]);
    assert.equal(await state.run(), 'processed');
    assert.equal(state.replies[0][5], '您好\n何时入职？');
});

test('keeps the previous reply boundary even when the self message is non-text', async () => {
    const state = setup([{messages: [message('101', '旧问题'), message('102', '', true, {type: 5}),
        message('105', '何时入职？')], hasMore: false}]);
    await state.run();
    assert.equal(state.replies[0][5], '何时入职？');
});

test('excludes other contacts and system messages from the reply context', async () => {
    const other = {...message('104', '其他联系人'), from: {uid: 99}};
    const system = {...message('103', '系统提示'), type: 4};
    const state = setup([{messages: [message('102', '您好', true), system, other, message('105', '何时入职？')], hasMore: false}]);
    await state.run();
    assert.equal(state.replies[0][5], '何时入职？');
});

test('self-side system text does not truncate unanswered incoming messages', async () => {
    const state = setup([{messages: [message('102', '工作地点在上海'),
        message('103', '系统回执', true, {templateId: 3}), message('105', '何时入职？')], hasMore: false}]);
    await state.run();
    assert.equal(state.replies[0][5], '工作地点在上海\n何时入职？');
});

test('history failures never fall back to replying with incomplete context', async () => {
    const state = setup([{messages: [message('105', '何时入职？')], hasMore: true, minMsgId: '105'}, new Error('offline')]);
    await assert.rejects(state.run(), /offline/);
    assert.equal(state.replies.length, 0);
    assert.equal(state.saved.length, 0);
});

test('keeps readable card content and marks non-text messages in the context', async () => {
    const state = setup([{messages: [message('103', '', false, {type: 7, dialog: {text: '面试地点：上海'}}),
        message('104', '', false, {type: 5}), message('105', '何时入职？')], hasMore: false}]);
    await state.run();
    assert.equal(state.replies[0][5], '面试地点：上海\n[对方发送了非文本消息，内容无法读取]\n何时入职？');
});

test('does not reply when history is malformed or the expected latest message is missing', async () => {
    const malformed = setup([{}]);
    await assert.rejects(malformed.run(), /完整聊天历史/);
    assert.equal(malformed.saved.length, 0);
    const missing = setup([{messages: [message('104', '旧消息')], hasMore: false}]);
    assert.equal(await missing.run(), 'skipped');
    assert.equal(missing.replies.length, 0);
});

test('cancels a reply if the conversation changes while loading history', async () => {
    let current = true;
    const page = {get messages() {current = false; return [message('105', '何时入职？')];}, hasMore: false};
    const state = setup([page], () => current);
    assert.equal(await state.run(), 'skipped');
    assert.equal(state.replies.length, 0);
});

test('rejects pagination that makes no progress instead of sending partial context', async () => {
    const state = setup([
        {messages: [message('105', '何时入职？')], hasMore: true, minMsgId: '105'},
        {messages: [message('105', '何时入职？')], hasMore: true, minMsgId: '105'},
    ]);
    await assert.rejects(state.run(), /完整|历史|分页/);
    assert.equal(state.replies.length, 0);
});
