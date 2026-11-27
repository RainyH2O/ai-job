const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

function setup(sources = [], reply = async () => 'processed') {
    const source = fs.readFileSync(__dirname + '/../src/components/ui/BossMessage.vue', 'utf8')
        .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
    const compiled = ts.transpileModule(source + '\nexport {replyAllChats, checkAndCreateAIReplyButton};',
        {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
    const messages = [], records = [], elements = new Map(), timers = [];
    const parent = {querySelector: selector => elements.get(selector)};
    const anchor = {parentElement: parent, after(element) {elements.set('.' + element.className, element);}};
    elements.set('.batch-send-btn', anchor);
    const document = {
        querySelector: selector => elements.get(selector),
        createElement: () => ({style: {}, setAttribute() {},
            after(element) {elements.set('.' + element.className, element);},
            addEventListener(event, callback) {this[event] = callback;}})
    };
    const modules = {
        '../../utils/tools': {ElMessage: message => messages.push(message)},
        vue: {ref: value => ({value}), computed: callback => ({get value() {return callback();}}), onUnmounted() {}},
        '../../webSocket/protobuf': {}, '../../platform/utils': {},
        '../../platform/bossManualReply': {getSelectedConversation: () => undefined,
            getPendingConversations: () => sources, replyToConversation: reply},
        '../../platform/manualReply': {getLoadedConversations: () => [], canReplyToConversation: () => true},
        '../../platform/aiPower': {}, '../../platform/bossPlatform': {},
        '../../stores': {UserStore: () => ({user: {aiSeatStatus: true}})},
        '../../platform/conversationReplyMode': {isConversationManual: () => false},
        '../../platform/replyActivity': {getReplyActivityText: () => '联系人 12：延迟回复，剩余 30 秒'},
        '../../logging/record': {LogRecorder: class {
            info(message) {records.push(message);}
            error(message) {records.push(message);}
        }}
    };
    const exports = {};
    vm.runInNewContext(compiled, {exports, document,
        setInterval: callback => {timers.push(callback); return timers.length;},
        require: name => {assert.ok(name in modules, name); return modules[name];}});
    return {...exports, messages, records, elements, timers};
}

test('an empty batch stays clickable and explains why there are no manual conversations to process', async () => {
    const state = setup();
    state.checkAndCreateAIReplyButton();
    const button = state.elements.get('.ai-manual-reply-btn');
    assert.equal(button.disabled, false);
    await button.click();
    assert.ok(state.messages.some(message => /没有.*手动|暂无.*手动|自动模式/.test(message.message)));
    assert.ok(state.records.length > 0);
});

test('batch progress and failures are visible beside the button and recorded', async () => {
    const state = setup([{uid: 12}, {uid: 13}], async source => {
        if (source.uid === 13) throw new Error('offline');
        return 'processed';
    });
    state.checkAndCreateAIReplyButton();
    await state.replyAllChats();
    state.timers[0]();
    const status = state.elements.get('.ai-reply-status');
    assert.ok(status);
    assert.match(status.textContent, /处理 1.*失败 1/);
    assert.match(status.textContent, /offline/);
    assert.ok(state.records.some(message => /offline/.test(message)));
});
