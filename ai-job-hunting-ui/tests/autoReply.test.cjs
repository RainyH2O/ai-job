const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

const source = fs.readFileSync(__dirname + '/../src/webSocket/hookMain.ts', 'utf8');
const ast = ts.createSourceFile('hookMain.ts', source, ts.ScriptTarget.Latest, true);
const registration = ast.statements.find(statement => ts.isExpressionStatement(statement)
    && ts.isCallExpression(statement.expression)
    && statement.expression.expression.getText(ast) === 'setReceiveInterceptor');
const compiled = ts.transpileModule(registration.getText(ast),
    {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;

function setup(fail = false) {
    const user = {user: {aiSeatStatus: false}};
    const requests = [], errors = [];
    let receive;
    vm.runInNewContext(compiled, {
        setReceiveInterceptor: callback => {receive = callback;},
        decodeMqttAndProtobuf: message => message,
        getMsgBody: message => message.messages[0].body.text,
        normalizeNumber: value => Number(value),
        UserStore: () => user, userStore: undefined,
        Tools: {window: {_PAGE: {uid: '42'}}},
        logger: {trace() {}, debug() {}, info() {}, error: (...args) => errors.push(args)},
        logRecorder: {info() {}},
        BossOption: class {handlerBossMessage(...args) {
            requests.push(args);
            return fail ? Promise.reject(new Error('offline')) : Promise.resolve();
        }}
    });
    const message = {type: 1, messages: [{type: 1, from: {uid: 12}, to: {uid: 42}, body: {type: 1, text: 'hello'}}]};
    return {receive, user, requests, errors, message};
}

test('AI seat switch controls automatic replies without reloading', () => {
    const {receive, user, requests, message} = setup();
    assert.equal(receive(message), message);
    assert.equal(requests.length, 0);
    user.user.aiSeatStatus = true;
    assert.equal(receive(message), message);
    assert.equal(requests.length, 1);
    user.user.aiSeatStatus = false;
    receive(message);
    assert.equal(requests.length, 1);
});

test('automatic mode still ignores self messages when sender ID types differ', () => {
    const {receive, user, requests, message} = setup();
    user.user.aiSeatStatus = true;
    message.messages[0].from.uid = 42;
    receive(message);
    assert.equal(requests.length, 0);
});

test('automatic processing failures are logged without an unhandled rejection', async () => {
    const {receive, user, errors, message} = setup(true);
    user.user.aiSeatStatus = true;
    receive(message);
    await Promise.resolve();
    assert.equal(errors.length, 1);
    assert.equal(errors[0][1].message, 'offline');
});
