const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

const source = fs.readFileSync(__dirname + '/../src/platform/bossPlatform.ts', 'utf8');
const compiled = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022, esModuleInterop: true}}).outputText;
const types = {MSG_TEXT: 1, BOSS_OPERATION: 2, STOP: 3, AI_SERVICE_EXCEPTION: 4, REVIEW_REQUIRED: 5};
const protocol = {type: 1, messages: [{mid: '100', from: {uid: 12, name: 'HR', avatar: ''},
    to: {uid: 42}, type: 1, body: {type: 1, templateId: 1, text: 'hello'}}]};

function setup(answer, ask, aiSeatStatus = 1, preference = {}, options = {}) {
    const sent = [];
    const delays = [];
    const resumeRequests = [];
    const reviews = [];
    const activities = [];
    const processed = new Set();
    const logger = {info() {}, debug() {}, trace() {}, error() {}};
    const user = {aiSeatStatus, preference,
        resumeId: options.resumeId === undefined ? 'resume' : options.resumeId};
    const manualConversations = new Set();
    const revisions = new Map();
    const modules = {
        axios: {get: async () => ({data: {zpData: {friendList: [], result: []}}}),
            post: async (...args) => {
                resumeRequests.push(args);
                if (options.exchangeError) throw options.exchangeError;
                return {data: options.exchangeResponse || {code: 0}};
            }},
        '../webSocket/protobuf': {Message: class {constructor(data) {this.data = data;} send(syncLocal) {sent.push({...this.data, syncLocal}); return true;}},
            MessageRead: class {send() {}}},
        './utils': {Tools: {window: {_PAGE: {uid: 42}}, getEndChar: () => '\u200b', getCookieValue: () => '',
            sleep: async delay => {delays.push(delay); if (options.sleep) await options.sleep();}, getRandomNumber: () => 0},
            MessageCache: class {
                isMessageProcessed(bossId, key) {return processed.has(`${bossId}:${key}`);}
                markMessageAsProcessed(bossId, key) {processed.add(`${bossId}:${key}`);}
            }},
        '../stores': {UserStore: () => ({user})},
        '../logging': logger,
        '../logging/record': {LogRecorder: class {error() {}}},
        '../stores/types': {JobSeekerClonedAnswerTypeEnum: types, BossOperationTypeEnum: {SEND_RESUME: 1}},
        './aiPower': {AiPower: {ask: ask || (async () => ({data: {data: answer}}))}},
        './replyReview': {showReplyReview: (...args) => {reviews.push(args);}},
        './replyActivity': {setReplyActivity: (...args) => {activities.push(args);}},
        './manualReply': require('../src/platform/manualReply.ts'),
        './conversationReplyMode': {isAutomaticReplyEnabled: bossId => !!user.aiSeatStatus && !manualConversations.has(bossId),
            getConversationReplyRevision: bossId => revisions.get(bossId) || 0},
        '../utils/tools': {ElMessage() {}}, 'element-plus': {ElNotification() {}}
    };
    const exports = {};
    vm.runInNewContext(compiled, {exports, require: name => {
        assert.ok(name in modules, `unexpected import ${name}`);
        return modules[name];
    }, document: {querySelectorAll: () => []}, setTimeout() {}});
    const {BossOption} = exports;
    BossOption.bossUserInfoMap.set(12, {bossId: 12, encryptBossId: 'boss', encryptJobId: 'job'});
    return {boss: new BossOption(), sent, resumeRequests, reviews, delays, user, manualConversations, activities, revisions};
}

test('manual text reply sends through the existing transport', async () => {
    const {boss, sent} = setup({answerTypeList: [types.MSG_TEXT], answerContent: 'reply'});
    assert.equal(await boss.handlerBossMessage(protocol, 12, 'hello', 'manual', () => true), true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to_uid, '12');
    assert.equal(sent[0].content, 'reply\u200b');
    assert.equal(sent[0].syncLocal, true);
});

test('manual AI replies and review use the full context while filtering only the latest message', async () => {
    let question;
    const context = '对方拒绝了您的发送请求\n何时入职？';
    const {boss, reviews} = setup(null, async text => {
        question = text;
        return {data: {data: {answerTypeList: [types.REVIEW_REQUIRED], answerContent: 'draft'}}};
    }, 0);
    assert.equal(await boss.handlerBossMessage(protocol, 12, 'hello', 'manual', () => true, context), true);
    assert.equal(question, context);
    assert.equal(reviews[0][1], context);
});

test('manual replies skip the configured automatic reply delay', async () => {
    const {boss, delays} = setup({answerTypeList: [types.MSG_TEXT], answerContent: 'reply'},
        undefined, 1, {drE: true, dr: 30});
    await boss.handlerBossMessage(protocol, 12, 'hello', 'manual', () => true);
    assert.deepEqual(delays, []);
});

test('automatic replies retain the configured delay', async () => {
    const {boss, delays, sent} = setup({answerTypeList: [types.MSG_TEXT], answerContent: 'reply'},
        undefined, 1, {drE: true, dr: 30});
    await boss.handlerBossMessage(protocol, 12, 'hello');
    assert.deepEqual(delays, [30000]);
    assert.equal(sent[0].syncLocal, true);
});

test('turning automatic mode off invalidates an in-flight automatic reply', async () => {
    const {boss, sent, user} = setup(null, async () => {
        user.aiSeatStatus = 0;
        return {data: {data: {answerTypeList: [types.MSG_TEXT], answerContent: 'outdated'}}};
    });
    assert.equal(await boss.handlerBossMessage(protocol, 12, 'hello'), false);
    assert.equal(sent.length, 0);
});

test('a manual conversation ignores automatic messages while other conversations still reply', async () => {
    const {boss, sent, manualConversations} = setup({answerTypeList: [types.MSG_TEXT], answerContent: 'reply'});
    manualConversations.add(13);
    assert.equal(await boss.handlerBossMessage(protocol, 13, 'hello'), false);
    assert.equal(await boss.handlerBossMessage(protocol, 12, 'hello'), true);
    assert.equal(sent.length, 1);
});

test('pausing a conversation discards its pending automatic reply', async () => {
    const {boss, sent, manualConversations} = setup(null, async () => {
        manualConversations.add(12);
        return {data: {data: {answerTypeList: [types.MSG_TEXT], answerContent: 'reply'}}};
    });
    assert.equal(await boss.handlerBossMessage(protocol, 12, 'hello'), false);
    assert.equal(sent.length, 0);
});

test('manual replies work with AI seat disabled and explicitly identify manual requests', async () => {
    let request;
    const {boss, sent} = setup(null, async (...args) => {
        request = args;
        return {data: {data: {answerTypeList: [types.MSG_TEXT], answerContent: 'reply'}}};
    }, 0);
    assert.equal(await boss.handlerBossMessage(protocol, 12, 'hello', 'manual', () => true), true);
    assert.equal(request[4], true);
    assert.equal(sent.length, 1);
});

test('automatic replies still respect the AI seat switch', async () => {
    const {boss, sent} = setup(null, async () => {throw new Error('must not call AI');}, 0);
    assert.equal(await boss.handlerBossMessage(protocol, 12, 'hello'), false);
    assert.equal(sent.length, 0);
});

test('drops an AI result when the conversation changes while awaiting it', async () => {
    let current = true;
    const {boss, sent, resumeRequests} = setup(null, async () => {
        current = false;
        return {data: {data: {answerTypeList: [types.MSG_TEXT, types.BOSS_OPERATION],
            answerContent: 'outdated', operationTypeList: [1]}}};
    });
    assert.equal(await boss.handlerBossMessage(protocol, 12, 'hello', 'manual', () => current), false);
    assert.equal(sent.length, 0);
    assert.equal(resumeRequests.length, 0);
});

test('does not send a resume without the explicit SEND_RESUME operation', async () => {
    const {boss, resumeRequests} = setup({answerTypeList: [types.BOSS_OPERATION], operationTypeList: []});
    await boss.handlerBossMessage(protocol, 12, 'hello', 'manual', () => true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(resumeRequests.length, 0);
});

test('manual standard resume requests use the existing resume send operation without asking AI', async () => {
    const {boss, resumeRequests} = setup(null, async () => {throw Error('must not call AI');}, 0);
    const request = {...protocol, messages: [{...protocol.messages[0],
        body: {type: 1, text: '方便发一份简历过来吗？'}}]};
    assert.equal(await boss.handlerBossMessage(request, 12, request.messages[0].body.text, 'manual', () => true), true);
    assert.equal(resumeRequests.length, 1);
    assert.match(resumeRequests[0][0], /exchange\/request$/);
    assert.equal(resumeRequests[0][1].type, 3);
    assert.equal(resumeRequests[0][1].encryptResumeId, 'resume');
});

test('manual resume request cards accept the request instead of sending a second invitation', async () => {
    const {boss, resumeRequests} = setup(null, async () => {throw Error('must not call AI');}, 0);
    const text = '我想要一份您的附件简历，您是否同意';
    const request = {...protocol, messages: [{...protocol.messages[0], type: 3,
        body: {type: 7, dialog: {text, operated: false}}}]};
    assert.equal(await boss.handlerBossMessage(request, 12, text, 'manual', () => true), true);
    assert.equal(resumeRequests.length, 1);
    assert.match(resumeRequests[0][0], /exchange\/accept$/);
    assert.equal(resumeRequests[0][1].type, 4);
    assert.equal(resumeRequests[0][1].mid, '100');
    assert.equal(resumeRequests[0][1].encryptResumeId, 'resume');
});

test('manual resume requests report a missing resume instead of being marked processed', async () => {
    const {boss, resumeRequests} = setup(null, undefined, 0, {}, {resumeId: ''});
    await assert.rejects(boss.sendResumeFile(12, () => true), /请先导入简历/);
    assert.equal(resumeRequests.length, 0);
});

test('manual resume operations surface server rejections and network failures', async () => {
    for (const options of [{exchangeResponse: {code: 1, message: 'resume rejected'}},
        {exchangeError: new Error('network offline')}]) {
        const {boss} = setup(null, undefined, 0, {}, options);
        await assert.rejects(boss.sendResumeFile(12, () => true), /resume rejected|network offline/);
        await assert.rejects(boss.preReplyMsg(protocol, {securityId: 'security'},
            '我想要一份您的附件简历，您是否同意', () => true), /resume rejected|network offline/);
    }
});

test('does not send a resume after the conversation is no longer current', async () => {
    const {boss, resumeRequests} = setup(null);
    assert.equal(await boss.sendResumeFile(12, () => false), false);
    assert.equal(resumeRequests.length, 0);
});

test('sends a resume for an explicit SEND_RESUME operation', async () => {
    const {boss, resumeRequests} = setup({answerTypeList: [types.BOSS_OPERATION], operationTypeList: [1]});
    await boss.handlerBossMessage(protocol, 12, 'hello', 'manual', () => true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(resumeRequests.length, 1);
});

test('requires review confirmation and checks the conversation again before sending', async () => {
    let current = true;
    const {boss, reviews, sent} = setup({answerTypeList: [types.REVIEW_REQUIRED], answerContent: 'draft'});
    await boss.handlerBossMessage(protocol, 12, 'hello', 'manual', () => current);
    assert.equal(sent.length, 0);
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0][2], 'draft');
    current = false;
    assert.equal(await reviews[0][3]('edited reply'), false);
    assert.equal(sent.length, 0);
});

test('explicitly skipping a review updates its activity without sending a reply', async () => {
    const {boss, reviews, sent, activities} = setup({answerTypeList: [types.REVIEW_REQUIRED], answerContent: 'draft'});
    await boss.handlerBossMessage(protocol, 12, 'hello', 'manual', () => true);
    reviews[0][4]();
    assert.equal(sent.length, 0);
    assert.equal(activities.at(-1)[1], 'skipped');
    assert.match(activities.at(-1)[2], /跳过.*审核/);
});

test('automatic failures release the message so the same delivery can be retried', async () => {
    let attempts = 0;
    const {boss, sent, activities} = setup(null, async () => {
        if (++attempts === 1) throw new Error('offline');
        return {data: {data: {answerTypeList: [types.MSG_TEXT], answerContent: 'reply'}}};
    });
    await assert.rejects(boss.handlerBossMessage(protocol, 12, 'hello'), /offline/);
    assert.equal(await boss.handlerBossMessage(protocol, 12, 'hello'), true);
    assert.equal(sent.length, 1);
    assert.ok(activities.some(([, state, detail]) => state === 'failed' && detail.includes('offline')));
});

test('automatic deduplication uses message IDs and locks duplicate deliveries before awaiting AI', async () => {
    let release;
    const {boss, sent} = setup(null, () => new Promise(resolve => {release = resolve;}));
    const first = boss.handlerBossMessage(protocol, 12, 'hello');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await boss.handlerBossMessage(protocol, 12, 'hello'), false);
    release({data: {data: {answerTypeList: [types.MSG_TEXT], answerContent: 'reply'}}});
    assert.equal(await first, true);
    assert.equal(await boss.handlerBossMessage(protocol, 12, 'hello'), false);
    const next = {...protocol, messages: [{...protocol.messages[0], mid: '101'}]};
    const second = boss.handlerBossMessage(next, 12, 'hello');
    await new Promise(resolve => setImmediate(resolve));
    release({data: {data: {answerTypeList: [types.MSG_TEXT], answerContent: 'reply'}}});
    assert.equal(await second, true);
    assert.equal(sent.length, 2);
});

test('delay publishes its deadline and cancels before contacting AI when automatic mode is disabled', async () => {
    let calls = 0;
    const {boss, activities, user} = setup(null, async () => {calls++;}, 1, {drE: true, dr: 30});
    const started = Date.now();
    const pending = boss.handlerBossMessage(protocol, 12, 'hello');
    user.aiSeatStatus = 0;
    assert.equal(await pending, false);
    assert.equal(calls, 0);
    assert.ok(activities.some(([, state, , dueAt]) => state === 'waiting' && dueAt >= started + 30000));
    assert.equal(activities.at(-1)[1], 'skipped');
});

test('AI service errors and STOP decisions have visible outcomes', async () => {
    const failed = setup({answerTypeList: [types.AI_SERVICE_EXCEPTION]});
    await assert.rejects(failed.boss.handlerBossMessage(protocol, 12, 'hello'), /AI服务异常/);
    assert.equal(failed.activities.at(-1)[1], 'failed');
    const stopped = setup({answerTypeList: [types.STOP]});
    assert.equal(await stopped.boss.handlerBossMessage(protocol, 12, 'hello'), false);
    assert.match(stopped.activities.at(-1)[2], /后端.*停止|无需回复/);
});

test('manual recovery can run during an automatic delay and the paused automatic task never revives', async () => {
    let release;
    const {boss, sent, manualConversations, revisions} = setup({answerTypeList: [types.MSG_TEXT], answerContent: 'reply'},
        undefined, 1, {drE: true, dr: 30}, {sleep: () => new Promise(resolve => {release = resolve;})});
    const automatic = boss.handlerBossMessage(protocol, 12, 'hello');
    manualConversations.add(12);
    revisions.set(12, 1);
    assert.equal(await boss.handlerBossMessage(protocol, 12, 'hello', 'manual', () => true), true);
    manualConversations.delete(12);
    revisions.set(12, 2);
    release();
    assert.equal(await automatic, false);
    assert.equal(sent.length, 1);
});
