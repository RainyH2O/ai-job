const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

function setup() {
    const source = fs.readFileSync(__dirname + '/../src/webSocket/hookMain.ts', 'utf8');
    const ast = ts.createSourceFile('hookMain.ts', source, ts.ScriptTarget.Latest, true);
    const names = new Set(['originalWebSocket', 'TARGET_URL', 'hookedSockets', 'hookPrototype', 'hookReceived',
        'WebSocketProxy', 'hookReceiveForInstance', 'hookExistingWebSockets']);
    const selected = ast.statements.filter(statement => names.has(statement.name?.getText(ast))
        || (ts.isVariableStatement(statement) && statement.declarationList.declarations
            .some(declaration => names.has(declaration.name.getText(ast)))));
    const compiled = ts.transpileModule(selected.map(statement => statement.getText(ast)).join('\n')
        + '\nexport {WebSocketProxy, hookExistingWebSockets};',
        {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
    class Socket {
        constructor(url) {this.url = url; this.listeners = []; this.onmessage = null;}
        addEventListener(event, callback) {if (event === 'message') this.listeners.push(callback);}
        send() {}
        receive(data) {
            const event = {data};
            this.listeners.forEach(callback => callback(event));
            this.onmessage?.(event);
        }
    }
    const received = [], page = {WebSocket: Socket}, exports = {};
    vm.runInNewContext(compiled, {exports, Tools: {window: page},
        receiveInterceptor: data => {received.push(data); return data;}, sendInterceptor: null,
        logRecorder: {info() {}}, setTimeout() {}});
    return {...exports, Socket, received};
}

test('reconnecting to the same chat URL continues to deliver automatic reply events', () => {
    const {WebSocketProxy, received} = setup();
    for (let index = 0; index < 2; index++) {
        const socket = new WebSocketProxy('wss://example.com/chat');
        socket.onmessage = () => {};
        socket.receive(`message ${index}`);
    }
    assert.deepEqual(received, ['message 0', 'message 1']);
});

test('receive hooks also observe sockets whose page uses addEventListener', () => {
    const {WebSocketProxy, received} = setup();
    const socket = new WebSocketProxy('wss://example.com/chat');
    let pageMessages = 0;
    socket.addEventListener('message', () => pageMessages++);
    socket.receive('hello');
    assert.deepEqual(received, ['hello']);
    assert.equal(pageMessages, 1);
});

test('existing socket fallback ignores other URLs and hooks each chat reconnection only once', () => {
    const {Socket, hookExistingWebSockets, received} = setup();
    hookExistingWebSockets();
    const unrelated = new Socket('wss://example.com/other');
    unrelated.send('ping');
    unrelated.receive('ignore');
    for (let index = 0; index < 2; index++) {
        const socket = new Socket('wss://example.com/chat');
        socket.send('ping');
        socket.send('ping');
        socket.receive(`message ${index}`);
    }
    assert.deepEqual(received, ['message 0', 'message 1']);
});

test('overlapping connections with the same URL are each observed only once', () => {
    const {Socket, hookExistingWebSockets, received} = setup();
    hookExistingWebSockets();
    const first = new Socket('wss://example.com/chat');
    const second = new Socket('wss://example.com/chat');
    first.send('ping');
    second.send('ping');
    first.send('ping');
    first.receive('first');
    second.receive('second');
    assert.deepEqual(received, ['first', 'second']);
});

test('pre-existing sockets can still be hooked after a proxy socket is constructed', () => {
    const {Socket, WebSocketProxy, hookExistingWebSockets, received} = setup();
    const existing = new Socket('wss://example.com/chat');
    hookExistingWebSockets();
    new WebSocketProxy('wss://example.com/chat');
    existing.send('ping');
    existing.receive('hello');
    assert.deepEqual(received, ['hello']);
});
