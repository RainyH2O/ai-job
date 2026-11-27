const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

function setup({cached = true, fail = false, update} = {}) {
    const source = fs.readFileSync(__dirname + '/../src/webSocket/hookMain.ts', 'utf8');
    const ast = ts.createSourceFile('hookMain.ts', source, ts.ScriptTarget.Latest, true);
    const registration = ast.statements.find(statement => ts.isExpressionStatement(statement)
        && ts.isCallExpression(statement.expression)
        && statement.expression.expression.getText(ast) === 'setSendInterceptor');
    const compiled = ts.transpileModule(registration.getText(ast),
        {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
    const manual = new Set(), errors = [];
    const revisions = new Map();
    let send;
    vm.runInNewContext(compiled, {
        setSendInterceptor: callback => {send = callback;},
        decodeMqttAndProtobuf: data => data, getMsgBody: data => data.messages[0].body.text,
        normalizeNumber: Number, filter: () => false,
        Tools: {getEndChar: () => '\u200b'}, logger: {trace() {}, debug() {}},
        logRecorder: {info() {}, error: (...args) => errors.push(args)},
        setConversationManual: (bossId, value) => {
            revisions.set(bossId, (revisions.get(bossId) || 0) + 1);
            if (value) manual.add(bossId); else manual.delete(bossId);
        },
        getConversationReplyRevision: bossId => revisions.get(bossId) || 0,
        BossOption: {getBossUserInfoByCache: () => cached ? {jobTitle: 'HR'} : undefined,
            buildJobKey: () => 'job:42'},
        AiPower: {updateAskStatus: update || (async () => {
            if (fail) throw new Error('offline');
            return {data: {data: true}};
        })}
    });
    const message = text => ({messages: [{to: {uid: 12}, body: {text}}]});
    return {send, manual, errors, message};
}

test('typing a manual message immediately updates the local reply mode even without cached contact data', () => {
    for (const cached of [true, false]) {
        const state = setup({cached});
        state.send(state.message('my reply'));
        assert.equal(state.manual.has(12), true);
    }
});

test('AI messages do not pause the conversation and start resumes it after the server succeeds', async () => {
    const state = setup();
    state.send(state.message('AI reply\u200b'));
    assert.equal(state.manual.has(12), false);
    state.manual.add(12);
    state.send(state.message('start'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.manual.has(12), false);
});

test('failed session status updates are recorded and do not produce unhandled rejections', async () => {
    const state = setup({fail: true});
    state.manual.add(12);
    state.send(state.message('start'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.manual.has(12), true);
    assert.equal(state.errors.length, 1);
});

test('a delayed start response cannot undo a newer manual message', async () => {
    const requests = [];
    const state = setup({update: () => new Promise(resolve => requests.push(resolve))});
    state.manual.add(12);
    state.send(state.message('start'));
    state.send(state.message('my manual reply'));
    requests[0]({data: {data: true}});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.manual.has(12), true);
    requests[1]({data: {data: true}});
});
