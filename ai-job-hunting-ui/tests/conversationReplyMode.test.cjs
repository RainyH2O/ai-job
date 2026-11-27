const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

function setup() {
    const user = {aiSeatStatus: true};
    const page = {_PAGE: {uid: 42}};
    const modules = {
        '../stores': {UserStore: () => ({user})},
        './utils': {Tools: {window: page}}
    };
    const exports = {};
    const source = fs.readFileSync(__dirname + '/../src/platform/conversationReplyMode.ts', 'utf8');
    const compiled = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
    vm.runInNewContext(compiled, {exports, require: name => modules[name]});
    return {...exports, user, page};
}

test('pausing one conversation leaves other conversations automatic and resets on reload', () => {
    const state = setup();
    state.setConversationManual(12, true);
    assert.equal(state.isAutomaticReplyEnabled(12), false);
    assert.equal(state.isAutomaticReplyEnabled(13), true);
    assert.equal(setup().isAutomaticReplyEnabled(12), true);
    state.setConversationManual(12, false);
    assert.equal(state.isAutomaticReplyEnabled(12), true);
});

test('global off makes all conversations manual and global on preserves individual choices', () => {
    const state = setup();
    state.setConversationManual(12, true);
    state.user.aiSeatStatus = false;
    assert.equal(state.isAutomaticReplyEnabled(12), false);
    assert.equal(state.isAutomaticReplyEnabled(13), false);
    state.user.aiSeatStatus = true;
    assert.equal(state.isAutomaticReplyEnabled(12), false);
    assert.equal(state.isAutomaticReplyEnabled(13), true);
});

test('conversation choices belong to the current BOSS account', () => {
    const state = setup();
    state.setConversationManual(12, true);
    state.page._PAGE.uid = 99;
    assert.equal(state.isAutomaticReplyEnabled(12), true);
});

test('each mode change advances a revision so paused automatic work cannot revive after resuming', () => {
    const state = setup();
    const initial = state.getConversationReplyRevision(12);
    state.setConversationManual(12, true);
    assert.notEqual(state.getConversationReplyRevision(12), initial);
    const paused = state.getConversationReplyRevision(12);
    state.setConversationManual(12, false);
    assert.notEqual(state.getConversationReplyRevision(12), paused);
    assert.equal(state.isAutomaticReplyEnabled(12), true);
    assert.equal(state.getConversationReplyRevision(13), 0);
});
