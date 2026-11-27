const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

function setup() {
    const logs = [];
    const exports = {};
    const source = fs.readFileSync(__dirname + '/../src/platform/replyActivity.ts', 'utf8');
    const compiled = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
    vm.runInNewContext(compiled, {exports, require: () => ({LogRecorder: class {
        info(message) {logs.push(message);}
        error(message) {logs.push(message);}
    }})});
    return {...exports, logs};
}

test('countdowns use absolute deadlines and do not add a log every second', () => {
    const state = setup();
    state.setReplyActivity(12, 'waiting', '延迟回复', 31000);
    assert.match(state.getReplyActivityText(1000), /30 秒/);
    assert.match(state.getReplyActivityText(21000), /10 秒/);
    assert.match(state.getReplyActivityText(32000), /即将执行/);
    assert.equal(state.logs.length, 1);
});

test('active replies remain visible when another conversation has completed', () => {
    const state = setup();
    state.setReplyActivity(12, 'waiting', '延迟回复', 31000);
    state.setReplyActivity(13, 'sent', '已发送');
    assert.match(state.getReplyActivityText(1000), /12.*30 秒/);
    state.setReplyActivity(12, 'failed', '网络离线');
    assert.match(state.getReplyActivityText(1000), /网络离线/);
    assert.ok(state.logs.some(message => message.includes('网络离线')));
});

test('one contact can have multiple pending messages without losing the later countdown', () => {
    const state = setup();
    state.setReplyActivity(12, 'waiting', '延迟回复 A', 31000, 'message-A');
    state.setReplyActivity(12, 'waiting', '延迟回复 B', 41000, 'message-B');
    state.setReplyActivity(12, 'sent', 'A 已发送', undefined, 'message-A');
    assert.match(state.getReplyActivityText(21000), /B.*20 秒/);
});
