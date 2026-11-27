const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

const source = fs.readFileSync(__dirname + '/../src/webSocket/protobuf.ts', 'utf8');
const compiled = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022, esModuleInterop: true}}).outputText;

function setup({failSend = false, failLocalUpdate = false, connected = true} = {}) {
    const sent = [], local = [], order = [];
    const page = {_PAGE: {uid: 42, name: 'Me', tinyAvatar: 'avatar'}};
    if (connected) page.ChatWebsocket = {
        send(message) {
            if (failSend) throw new Error('disconnected');
            sent.push(message);
            order.push('send');
        },
        message$: {next(messages) {
            if (failLocalUpdate) throw new Error('UI error');
            local.push(...messages);
            order.push('local');
        }}
    };
    const modules = {
        protobufjs: require('protobufjs'),
        '../platform/utils': {Tools: {window: page}},
        '../logging': {}, '../logging/record': {LogRecorder: class {error() {} warn() {}}}
    };
    const exports = {};
    vm.runInNewContext(compiled, {exports, require: name => {
        assert.ok(name in modules, name);
        return modules[name];
    }});
    const message = new exports.Message({form_uid: '42', to_uid: '12', to_name: 'boss',
        content: 'reply', image: undefined});
    return {message, sent, local, order, page};
}

test('manual sends publish one local message after sending, using native numeric identities', () => {
    const {message, sent, local, order, page} = setup();
    assert.equal(message.send(true), true);
    assert.equal(sent.length, 1);
    assert.equal(local.length, 1);
    assert.deepEqual(order, ['send', 'local']);
    assert.equal(local[0].from.uid, page._PAGE.uid);
    assert.equal(local[0].to.uid, 12);
    assert.equal(local[0].mid, Number(message.msgObj.mid));
    assert.equal(local[0].cmid, local[0].mid);
    assert.equal(local[0].body.text, 'reply');
    assert.equal(local[0].newSubmit, true);
    assert.equal(local[0].status, 0);
});

test('failed sends neither display nor report a successful message', () => {
    const {message, sent, local} = setup({failSend: true});
    assert.equal(message.send(true), false);
    assert.equal(sent.length, 0);
    assert.equal(local.length, 0);
});

test('a failed local update does not make an already sent message eligible for resending', () => {
    const {message, sent} = setup({failLocalUpdate: true});
    assert.equal(message.send(true), true);
    assert.equal(sent.length, 1);
});

test('legacy sends do not publish a new local event by default', () => {
    const {message, local} = setup();
    assert.equal(message.send(), true);
    assert.equal(local.length, 0);
});

test('missing transport is not reported as a successful send', () => {
    const {message, local} = setup({connected: false});
    assert.equal(message.send(true), false);
    assert.equal(local.length, 0);
});
